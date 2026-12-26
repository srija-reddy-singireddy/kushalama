// Usage: npm run db:migrate
import { connect, migrate } from "../src/db.ts";
import { databaseCa, required } from "../src/env.ts";

const { db, close } = connect(required("DATABASE_URL"), databaseCa());
const ran = await migrate(db);
console.log(ran.length > 0 ? `Done: ${ran.join(", ")}` : "The database is already up to date.");
await close();
