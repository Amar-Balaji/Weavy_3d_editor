/** @type {import('next').NextConfig} */
const nextConfig = {
  // OpenCV.js (WASM) needs these node polyfills disabled for the browser bundle
  webpack: (config) => {
    config.resolve.fallback = {
      ...(config.resolve.fallback || {}),
      fs: false,
      path: false,
      crypto: false,
    };
    return config;
  },
};

module.exports = nextConfig;
