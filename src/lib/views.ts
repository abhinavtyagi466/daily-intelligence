export const viewIds = [
  "overview", "trends", "technologies", "startups", "cognition", "papers", "patterns", "stories", "sources", "health",
] as const;

export type View = (typeof viewIds)[number];
