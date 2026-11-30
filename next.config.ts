import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import type { NextConfig } from "next";

/**
 * Next blocks cross-origin requests for dev resources by default. If you open
 * the app through the machine's LAN or Tailscale address (not localhost), the
 * page renders but its client JavaScript never hydrates, so buttons do nothing.
 * Allow this machine's non-loopback IPv4 addresses and hostnames as well as
 * localhost.
 */
function localAddresses(): Set<string> {
  const addresses = new Set<string>();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) addresses.add(entry.address);
    }
  }
  return addresses;
}

function tailscaleNames(): string[] {
  try {
    const raw = execFileSync("tailscale", ["status", "--json"], {
      encoding: "utf8",
      timeout: 2_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const status = JSON.parse(raw) as { Self?: { DNSName?: string }; MagicDNSSuffix?: string };
    const suffix = status.MagicDNSSuffix?.replace(/\.$/, "");
    const names = [status.Self?.DNSName, suffix ? `${os.hostname()}.${suffix}` : ""];
    return names.map((name) => name?.replace(/\.$/, "") ?? "").filter(Boolean);
  } catch {
    return [];
  }
}

function devOrigins(): string[] {
  const hostname = os.hostname();
  const origins = new Set(["localhost", "127.0.0.1", hostname, `${hostname}.local`]);
  const addresses = localAddresses();
  for (const address of addresses) origins.add(address);

  if (process.env.NODE_ENV !== "production") {
    for (const name of tailscaleNames()) origins.add(name);
  }

  // Tailscale and other tools often map the machine's MagicDNS name in
  // /etc/hosts. Include any hostname that points at one of our own addresses.
  try {
    const hosts = fs.readFileSync("/etc/hosts", "utf8");
    for (const line of hosts.split(/\r?\n/)) {
      const [ip, ...names] = line.replace(/#.*/, "").trim().split(/\s+/);
      if (!ip || !addresses.has(ip)) continue;
      for (const name of names) {
        if (name) origins.add(name);
      }
    }
  } catch {
    // /etc/hosts is optional (for example, in a Windows container).
  }

  for (const origin of (process.env["DEV_ORIGINS"] ?? "").split(",")) {
    const trimmed = origin.trim();
    if (trimmed) origins.add(trimmed);
  }

  return [...origins];
}

const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), screen-wake-lock=(self)",
  },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["better-sqlite3"],
  allowedDevOrigins: devOrigins(),
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/(.*)", headers: SECURITY_HEADERS },
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
  experimental: {
    agentUpgrade: "security",
  },
};

export default nextConfig;
