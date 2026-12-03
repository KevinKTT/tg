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
            "radial-gradient(circle at 50% 42%, rgba(255, 132, 66, 0.24), rgba(16, 13, 11, 0) 62%), radial-gradient(circle at 72% 78%, rgba(127, 184, 201, 0.18), rgba(16, 13, 11, 0) 45%)",
          backgroundColor: "#100d0b",
          borderRadius: 40,
          color: "#ff8442",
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
