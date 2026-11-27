import { z } from "zod";
import { categoriesForDetectors } from "../catalog/data-categories.ts";
import { auditOrg } from "../db.ts";
import { ROPA_TEMPLATE_VERSION } from "../catalog/ropa-questions.ts";
import * as llm from "../llm/ropa-tasks.ts";
import * as svc from "../ropa-service.ts";
import * as discovery from "../store/discovery.ts";
import * as ropa from "../store/ropa.ts";
import { HttpError, actorOf, body, handle, type Req } from "./shared.ts";

const orgOf = (req: Req) => {
  const id = Number(req.params.orgId);
  if (!ropa.getOrganisation(id)) throw new HttpError(404, "Organisation not found");
  return id;
};

const scanOf = (req: Req, orgId: number) => {
  const scan = discovery.getScan(Number(req.params.scanId));
  if (!scan || scan.organisation_id !== orgId) throw new HttpError(404, "Scan not found");
  return scan;
};

/**
 * Report schema. Deliberately narrow: the scanner sends metadata and counts, and anything that looks
 * like raw content is rejected rather than stored.
 */
const FindingSchema = z.object({
  location: z.string().min(1),
  file_name: z.string().nullish(),
  format: z.string().nullish(),
  source_kind: z.enum(["filesystem", "file_share", "database", "saas", "cloud_storage", "endpoint"]),
  data_types: z.array(z.string()).default([]),
  match_counts: z.record(z.string(), z.number()).default({}),
  confidence: z.number().min(0).max(1).nullish(),
  size_bytes: z.number().nullish(),
  last_modified: z.string().nullish(),
  owner: z.string().nullish(),
  readable_by: z.string().nullish(),
  change_frequency: z.string().nullish(),
  parsed: z.boolean().default(true),
  masked_samples: z.array(z.string()).nullish(),
}).strict();

const ReportSchema = z.object({
  report_version: z.literal(1),
  host: z.string().min(1),
  scanner_version: z.string().min(1),
  started_at: z.string().nullish(),
  completed_at: z.string().nullish(),
  targets: z.array(z.unknown()).default([]),
  baseline_report_hash: z.string().nullish(),
  findings: z.array(FindingSchema),
  /** Paths or connections the scanner could not read. Kept so coverage gaps are visible. */
  errors: z.array(z.string()).default([]),
}).strict();

/** A masked sample must not contain a run of digits long enough to be a real identifier. */
const looksUnmasked = (s: string) => /\d{6,}/.test(s.replace(/\s|-/g, ""));

export const discoveryRoutes = {
  "/api/organisations/:orgId/scans": {
    GET: handle((req) => discovery.listScans(orgOf(req))),
    POST: handle(async (req) => {
      const org = orgOf(req);
      const actor = actorOf(req);
      const report = await body(req, ReportSchema);

      const offending = report.findings.flatMap((f) => (f.masked_samples ?? []).filter(looksUnmasked));
      if (offending.length) {
        throw new HttpError(422, "The report contains samples that are not masked. Re-run the scanner without raw samples.", { count: offending.length });
      }

      const result = discovery.importScan(org, {
        host: report.host,
        scanner_version: report.scanner_version,
        started_at: report.started_at ?? null,
        completed_at: report.completed_at ?? null,
        targets: report.targets,
        baseline_report_hash: report.baseline_report_hash ?? null,
        findings: report.findings.map((f) => ({ ...f, parsed: f.parsed })),
      }, actor);

      if (result.duplicate) throw new HttpError(409, "This report has already been imported.");
      return { ...result, unreadable: report.errors.length, unreadable_examples: report.errors.slice(0, 5) };
    }),
  },

  "/api/organisations/:orgId/scans/:scanId": {
    GET: handle((req) => {
      const org = orgOf(req);
      const scan = scanOf(req, org);
      return {
        scan,
        counts: discovery.countFindings(scan.id),
        clusters: discovery.listClusters(scan.id),
      };
    }),
  },

  "/api/organisations/:orgId/scans/:scanId/findings": {
    GET: handle((req) => {
      const org = orgOf(req);
      const scan = scanOf(req, org);
      const url = new URL(req.url);
      return discovery.listFindings(scan.id, {
        status: url.searchParams.get("status") ?? undefined,
        clusterId: url.searchParams.get("cluster") ? Number(url.searchParams.get("cluster")) : undefined,
        limit: Number(url.searchParams.get("limit") ?? 200),
        offset: Number(url.searchParams.get("offset") ?? 0),
      });
    }),
    PATCH: handle(async (req) => {
      const org = orgOf(req);
      const scan = scanOf(req, org);
      const b = await body(req, z.object({ ids: z.array(z.number()).min(1), status: z.enum(["accepted", "rejected", "pending"]) }));
      discovery.setFindingStatus(scan.id, b.ids, b.status);
      auditOrg(org, actorOf(req), "discovery.findings_status", { scan_id: scan.id, count: b.ids.length, status: b.status });
      return { ok: true };
    }),
  },

  "/api/organisations/:orgId/scans/:scanId/cluster": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const actor = actorOf(req);
      const scan = scanOf(req, org);
      const groups = discovery.aggregateForClustering(scan.id);
      if (!groups.length) throw new HttpError(400, "No pending findings to cluster");
      const { data, model } = await llm.clusterFindings(groups, svc.orgContext(org));
      discovery.saveClusters(scan.id, data.clusters.map((c) => ({
        name: c.name, description: c.description, store_kind: c.store_kind, key_prefix: c.key_prefix,
        data_types: c.data_types, confidence: c.confidence, false_positive_risk: c.false_positive_risk,
        suggested_activity: c.suggested_activity,
      })));
      auditOrg(org, actor, "discovery.llm_cluster", { scan_id: scan.id, model, clusters: data.clusters.length, groups: groups.length });
      return { clusters: discovery.listClusters(scan.id), overall: data.overall, risks: data.risks, model };
    }),
  },

  /** Review gate: a cluster only becomes an asset (and optionally an activity) when a human says so. */
  "/api/organisations/:orgId/scans/:scanId/clusters/:clusterId/promote": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const actor = actorOf(req);
      const scan = scanOf(req, org);
      const cluster = discovery.getCluster(Number(req.params.clusterId));
      if (!cluster || cluster.scan_id !== scan.id) throw new HttpError(404, "Cluster not found");
      if (cluster.status !== "pending") throw new HttpError(409, `This cluster has already been ${cluster.status}.`);

      const b = await body(req, z.object({
        asset_name: z.string().trim().min(1),
        asset_kind: z.string(),
        country: z.string().nullish(),
        create_activity: z.boolean().default(false),
        activity_ref: z.string().trim().nullish(),
        activity_name: z.string().trim().nullish(),
        department: z.string().nullish(),
      }));

      const assetId = ropa.createAsset(org, {
        name: b.asset_name, kind: b.asset_kind, country: b.country ?? null,
        description: cluster.description ?? undefined, source: "discovered", scan_id: scan.id,
      } as never, actor);

      let activityId: number | undefined;
      if (b.create_activity) {
        if (!b.activity_ref || !b.activity_name) throw new HttpError(400, "A reference and name are needed to create an activity");
        if (ropa.listActivities(org).some((a) => a.ref === b.activity_ref)) throw new HttpError(409, `Reference ${b.activity_ref} is already used`);
        activityId = ropa.createActivity(org, {
          ref: b.activity_ref, name: b.activity_name, record_type: "controller",
          department: b.department ?? null, questionnaire_version: ROPA_TEMPLATE_VERSION,
        }, actor);
        ropa.linkAsset(activityId, assetId);

        // Seed the data categories the scan actually evidenced; everything else is left for a human.
        const categories = categoriesForDetectors(cluster.data_types);
        if (categories.length) {
          ropa.saveActivityAnswer(activityId, "ropa_data_categories", categories, false, "inferred", actor);
        }
        const suggested = cluster.suggested_activity as { purpose?: string; department?: string } | null;
        if (suggested?.purpose) {
          ropa.saveActivityAnswer(activityId, "ropa_purpose", suggested.purpose, false, "inferred", actor);
        }
      }

      discovery.setClusterStatus(cluster.id, "accepted", { asset_id: assetId, activity_id: activityId });
      auditOrg(org, actor, "discovery.promote", { cluster_id: cluster.id, asset_id: assetId, activity_id: activityId ?? null });
      return { asset_id: assetId, activity_id: activityId ?? null };
    }),
  },

  "/api/organisations/:orgId/scans/:scanId/clusters/:clusterId/reject": {
    POST: handle((req) => {
      const org = orgOf(req);
      const scan = scanOf(req, org);
      const cluster = discovery.getCluster(Number(req.params.clusterId));
      if (!cluster || cluster.scan_id !== scan.id) throw new HttpError(404, "Cluster not found");
      discovery.setClusterStatus(cluster.id, "rejected");
      auditOrg(org, actorOf(req), "discovery.reject", { cluster_id: cluster.id });
      return { ok: true };
    }),
  },
};
