if (process.env.NODE_ENV === "production") {
  console.error("Database test commands are forbidden in production.");
  process.exit(1);
}
process.env.NODE_ENV = "test";
await import("./load-env.mjs");
