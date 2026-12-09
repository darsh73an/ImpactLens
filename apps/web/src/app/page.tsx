import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";

import { Dashboard } from "../components/dashboard/dashboard";

export default async function Home() {
  const session = await auth();
  if (!session.userId || !session.sessionId) redirect("/sign-in");
  return <Dashboard key={session.sessionId} sessionId={session.sessionId} />;
}
