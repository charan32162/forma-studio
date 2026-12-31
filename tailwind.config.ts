import type { Config } from "tailwindcss";
export default {
  content: ["./app/**/*.tsx", "./components/**/*.tsx"],
  theme: { extend: { colors: { accent: "#b8a5ff", muted: "#a5a4b0" } } },
} satisfies Config;
