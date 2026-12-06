// Routing for the hosted demo (NEXT_PUBLIC_HOSTED_DEMO=1). No imports: next.config.ts loads this file.

/** Inlined at build time by Next (the literal name matters). */
export const HOSTED_DEMO: boolean = process.env.NEXT_PUBLIC_HOSTED_DEMO === "1";

/**
 * Routes that truly need the local stack, redirected to the notice page in hosted mode. Only /demo: it is the live
 * panel that starts real services and presses real Telegram buttons. Every other desktop page runs on recorded data.
 */
export const LOCAL_ONLY_ROUTES = ["/demo"] as const;

export type Redirect = { source: string; destination: string; permanent: false };

export function hostedRedirects(hosted: boolean): Redirect[] {
  if (!hosted) return [];
  return [
    ...LOCAL_ONLY_ROUTES.map((source) => ({ source, destination: "/local-stack", permanent: false as const })),
  ];
}
