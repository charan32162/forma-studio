/** @type {import("next").NextConfig} */
const config = {
  async headers() {
    return [
      {
        source: "/:path*",
        headers: Object.entries({
          "Content-Security-Policy":
            "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "X-Frame-Options": "DENY",
          "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        }).map(([key, value]) => ({ key, value })),
      },
    ];
  },
  devIndicators: false,
  poweredByHeader: false,
  serverExternalPackages: ["@fal-ai/client"],
};

export default config;
