// Usage: npm run db:migrate
import { connect, migrate } from "../src/db.ts";
import { databaseCa, required } from "../src/env.ts";
import { productionProblem } from "../src/settings.ts";

// Checked first, so the version that is running now keeps the database it knows.
const problem = productionProblem(process.env);
if (problem) {
  console.error(`Not changing the database. ${problem}`);
  process.exit(1);
}

const { db, close } = connect(required("DATABASE_URL"), databaseCa());
const ran = await migrate(db);
console.log(ran.length > 0 ? `Done: ${ran.join(", ")}` : "The database is already up to date.");
await close();
