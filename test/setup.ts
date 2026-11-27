// Tests always run against a throwaway database. Without this, `bun test` would open the live
// gap-engine.sqlite and write test organisations and users into it.
process.env.GAP_DB = ":memory:";
