import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// `npm run build` produces dist/index.html as one self-contained file, so the
// tool can be opened straight from disk or dropped onto any static host.
export default defineConfig({
  base: "./",
  plugins: [viteSingleFile()],
});
