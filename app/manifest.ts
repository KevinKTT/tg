import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "the garage",
    short_name: "tg",
    description: "CrossFit for KT and HT.",
    start_url: "/",
    display: "standalone",
    background_color: "#070c12",
    theme_color: "#070c12",
    icons: [
      { src: "/icon/any", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon/maskable", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
