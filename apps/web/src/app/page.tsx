import { Card } from "@/components/ui/card";

export default function Home() {
  return (
    <main className="grid min-h-screen place-items-center px-6 py-12">
      <Card className="w-full max-w-md">
        <h1 className="text-3xl font-semibold tracking-tight">ImpactLens</h1>
        <p className="mt-2 text-muted-foreground">Code change impact analyzer</p>
      </Card>
    </main>
  );
}
