import assert from "node:assert/strict";
import test from "node:test";
import consoleText from "../electron/sandbox/console-text.cjs";

const { decodeConsoleText } = consoleText;

test("sandbox output is UTF-8 when it is UTF-8 and the console code page otherwise", () => {
  assert.equal(decodeConsoleText(Buffer.from("北辰 ok\r\n", "utf8"), { codePage: 936 }), "北辰 ok\r\n");
  // "中文" in code page 936 (GBK), as Windows PowerShell writes it on a Chinese system.
  assert.equal(decodeConsoleText(Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0d, 0x0a]), { codePage: 936 }), "中文\r\n");
  assert.equal(decodeConsoleText(Buffer.from([0x82, 0xa0]), { codePage: 932 }), "あ");
  assert.equal(decodeConsoleText(Buffer.from([0xe9]), { codePage: 1252 }), "é");
  // A UTF-8 sequence cut by the output limit is still read as UTF-8.
  const cut = Buffer.from("完整的输出", "utf8").subarray(0, 14);
  assert.equal(decodeConsoleText(cut, { codePage: 936, truncated: true }), "完整的输");
  assert.equal(decodeConsoleText(Buffer.alloc(0)), "");
  // Without a known code page the bytes are decoded as UTF-8 with replacement characters, never dropped.
  assert.equal(decodeConsoleText(Buffer.from([0xd6, 0xd0]), { codePage: null }), "��");
});
