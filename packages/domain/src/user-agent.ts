const BROWSERS = [
  ["Edg/", "Edge"],
  ["Firefox/", "Firefox"],
  ["Chrome/", "Chrome"],
  ["CriOS/", "Chrome"],
  ["Safari/", "Safari"],
] as const;

const SYSTEMS = [
  ["iPhone", "iOS"],
  ["iPad", "iOS"],
  ["Mac OS", "macOS"],
  ["Windows", "Windows"],
  ["Android", "Android"],
  ["Linux", "Linux"],
] as const;

const named = (agent: string, names: ReadonlyArray<readonly [string, string]>) =>
  names.find(([marker]) => agent.includes(marker))?.[1];

export const userAgentNames = (agent: string) => ({
  browser: named(agent, BROWSERS),
  os: named(agent, SYSTEMS),
});
