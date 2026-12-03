import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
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
            "radial-gradient(circle at 50% 42%, rgba(255, 113, 59, 0.28), rgba(7, 12, 18, 0) 62%), radial-gradient(circle at 72% 78%, rgba(53, 224, 232, 0.2), rgba(7, 12, 18, 0) 45%)",
          backgroundColor: "#070c12",
          borderRadius: 40,
          color: "#ff713b",
          fontSize: 74,
          fontWeight: 650,
          letterSpacing: "-4px",
          marginRight: "-4px",
        }}
      >
        tg
      </div>
    ),
    { ...size },
  );
}
