
export type ParityArguments = { command: "capture" | "compare" | "readiness"; plan: string; base: URL; baseline: string | undefined; output: string };
/** Physical capture/compare and post-cleanup readiness deliberately use different plans. */
export function argumentsFor(argv: string[]): ParityArguments {
  const command = argv[0];
  if (command !== "capture" && command !== "compare" && command !== "readiness") throw new Error("Usage: verify-storage-parity.ts capture|compare --storage-plan PATH --base-url URL [--baseline PATH] --output PATH; readiness --reload-plan PATH --base-url URL --output PATH");
  const args = new Map<string, string>();
  for (let i = 1; i < argv.length; i += 2) {
    const allowed = command === "readiness" ? ["--reload-plan", "--base-url", "--output"] : ["--storage-plan", "--base-url", "--baseline", "--output"];
    if (!allowed.includes(argv[i]) || !argv[i + 1] || args.has(argv[i])) throw new Error("Invalid or duplicate parity argument");
    args.set(argv[i], argv[i + 1]);
  }
  const planArgument = command === "readiness" ? "--reload-plan" : "--storage-plan";
  for (const name of [planArgument, "--base-url", "--output", ...(command === "compare" ? ["--baseline"] : [])]) if (!args.get(name)) throw new Error(`Missing ${name}`);
  const base = new URL(args.get("--base-url")!);
  if (base.username || base.password || base.search || base.hash || !["http:", "https:"].includes(base.protocol)) throw new Error("Base URL must not contain credentials or query parameters");
  return { command, plan: args.get(planArgument)!, base, baseline: args.get("--baseline"), output: args.get("--output")! };
}
