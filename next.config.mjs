/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,

  images: {
    unoptimized: true,
  },

  // Keep TypeScript errors blocking production builds.
  typescript: {
    ignoreBuildErrors: false,
  },

  // Keep Turbopack scoped to this repository.
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
