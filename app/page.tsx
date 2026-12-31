import { headers } from "next/headers";
import Login from "../components/login";
import { sessionId } from "../lib/server/auth";
import Workspace from "../components/workspace";
export const dynamic = "force-dynamic";
export default async function Page() {
  if (!sessionId(await headers())) return <Login />;
  return (
    <Workspace
      recovery={process.env.FORMA_RECOVER_ONLY === "1"}
      supervised={process.env.FORMA_SUPERVISED === "1"}
      configured={Boolean(process.env.FAL_KEY?.trim())}
    />
  );
}
