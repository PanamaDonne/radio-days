import process from "node:process";

function adminDevOrigins() {
  const raw = process.env.RADIO_DAYS_ADMIN_HOSTS ?? "";
  const names = [];
  for (const part of raw.split(",")) {
    const name = part.trim().toLowerCase().replace(/\.$/, "");
    if (name.length > 0) names.push(name);
  }
  return names;
}

/** @type {import("next").NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  allowedDevOrigins: adminDevOrigins(),
};

export default nextConfig;
