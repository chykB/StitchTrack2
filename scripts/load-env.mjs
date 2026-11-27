import nextEnv from "@next/env";

// Match Next.js precedence; the project's only local configuration file is .env.
nextEnv.loadEnvConfig(process.cwd());
