import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

function componentSource(): string {
  return readFileSync(
    new URL("../../src/components/order/clothing-item-images.tsx", import.meta.url),
    "utf8",
  );
}

function panelCall(source: string, kind: "FABRIC" | "STYLE"): string {
  const start = source.indexOf('kind="' + kind + '"');
  assert.ok(start >= 0, "missing " + kind + " panel call");
  const end = source.indexOf("/>", start);
  assert.ok(end > start, "unterminated " + kind + " panel call");
  return source.slice(start, end);
}

test("both picture panels disable while one upload is active and keep the active panel distinct", () => {
  const source = componentSource();
  const fabric = panelCall(source, "FABRIC");
  const style = panelCall(source, "STYLE");

  assert.match(fabric, /busy=\{busyKind === "FABRIC"\}/);
  assert.match(fabric, /waiting=\{busyKind !== null && busyKind !== "FABRIC"\}/);
  assert.match(style, /busy=\{busyKind === "STYLE"\}/);
  assert.match(style, /waiting=\{busyKind !== null && busyKind !== "STYLE"\}/);

  // The pending-operation block remains separate from the temporary wait state,
  // and only the actively uploading panel reports the busy label.
  assert.match(source, /const inert = !ready \|\| busy \|\| blocked \|\| waiting;/);
  assert.match(source, /\{blocked && \(/);
  assert.match(
    source,
    /\{busy \? "Uploading\.\.\." : image \? "Replace picture" : "Upload picture"\}/,
  );
});

test("an upload that cannot start preserves the selected file input", () => {
  const source = componentSource();
  const submitStart = source.indexOf("async function submit(");
  const submitEnd = source.indexOf("return (", submitStart);
  assert.ok(submitStart >= 0 && submitEnd > submitStart);
  const submit = source.slice(submitStart, submitEnd);

  assert.match(
    submit,
    /const started = await onUpload\(kind, file, image\?\.assetId \?\? null\);/,
  );
  assert.match(
    submit,
    /if \(started && fileInput\.current\) fileInput\.current\.value = "";/,
  );
  assert.doesNotMatch(
    submit,
    /await onUpload\([^;]+\);\s*if \(fileInput\.current\) fileInput\.current\.value = "";/,
  );

  const uploadStart = source.indexOf("async function upload(");
  const uploadEnd = source.indexOf("async function checkStatus(", uploadStart);
  assert.ok(uploadStart >= 0 && uploadEnd > uploadStart);
  const upload = source.slice(uploadStart, uploadEnd);

  assert.match(
    upload,
    /async function upload\(kind: ImageKindValue, file: File, expectedAssetId: string \| null\): Promise<boolean>/,
  );
  assert.match(upload, /if \(!ready \|\| busyKind\) return false;/);
  assert.match(upload, /if \(file\.size === 0\) \{[\s\S]*?return false;\s*\}/);
  assert.match(upload, /if \(file\.size > maxInputBytes\) \{[\s\S]*?return false;\s*\}/);
  assert.doesNotMatch(upload, /\breturn;/);
  assert.match(
    upload,
    /finally \{\s*setBusyKind\(null\);\s*\}\s*return true;/,
  );
});
