import { auth } from "@clerk/nextjs/server";

import { proxyAnalysis } from "../../../../../lib/analysis-proxy";

type Context = { params: Promise<{ segments?: string[] }> };

async function handle(request: Request, { params }: Context) {
  return proxyAnalysis(request, (await params).segments, async () => {
    const session = await auth();
    return session.userId && session.sessionId ? session.getToken() : null;
  });
}

export { handle as GET, handle as POST, handle as DELETE };
