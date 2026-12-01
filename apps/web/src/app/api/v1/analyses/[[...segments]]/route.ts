import { proxyAnalysis } from "@/lib/analysis-proxy";

type Context = { params: Promise<{ segments?: string[] }> };

async function handle(request: Request, { params }: Context) {
  return proxyAnalysis(request, (await params).segments);
}

export { handle as GET, handle as POST };
