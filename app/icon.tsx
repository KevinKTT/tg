import { ImageResponse } from "next/og";

export function generateImageMetadata() {
  return [
    {
      id: "any",
      contentType: "image/png",
      size: { width: 512, height: 512 },
      alt: "the garage",
    },
    {
      id: "maskable",
      contentType: "image/png",
      size: { width: 512, height: 512 },
      alt: "the garage",
    },
  ];
}

export default async function Icon({ id }: { id: Promise<string | number> }) {
  const variant = await id;
  const maskable = variant === "maskable";
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundImage:
            "radial-gradient(circle at 50% 42%, rgba(255, 132, 66, 0.24), rgba(16, 13, 11, 0) 62%), radial-gradient(circle at 72% 78%, rgba(127, 184, 201, 0.18), rgba(16, 13, 11, 0) 45%)",
          backgroundColor: "#100d0b",
          borderRadius: maskable ? 0 : 116,
          color: "#ff8442",
          fontSize: maskable ? 190 : 210,
          fontWeight: 650,
          letterSpacing: "-10px",
          marginRight: "-10px",
        }}
      >
        tg
      </div>
    ),
    { width: 512, height: 512 },
  );
}
