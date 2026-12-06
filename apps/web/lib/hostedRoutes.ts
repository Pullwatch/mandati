// Routing for the hosted demo (NEXT_PUBLIC_HOSTED_DEMO=1). No imports: next.config.ts loads this file.

/** Inlined at build time by Next (the literal name matters). */
export const HOSTED_DEMO: boolean = process.env.NEXT_PUBLIC_HOSTED_DEMO === "1";

/** Routes that only work with the local stack: redirected to the notice page in hosted mode. */
export const LOCAL_ONLY_ROUTES = ["/shop", "/orders", "/proof", "/attack-lab", "/demo", "/versus"] as const;

export type Redirect = { source: string; destination: string; permanent: false };

export function hostedRedirects(hosted: boolean): Redirect[] {
  if (!hosted) return [];
  return [
    { source: "/", destination: "/control/phone", permanent: false },
    ...LOCAL_ONLY_ROUTES.map((source) => ({ source, destination: "/local-stack", permanent: false as const })),
  ];
}
