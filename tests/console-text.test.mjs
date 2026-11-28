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

test("PowerShell CLIXML errors read like console text, without the host's script prefix", () => {
  const { decodePowerShellStreams } = consoleText;
  const prefix = ["$ErrorActionPreference = 'Stop'", "Set-Location Beichen:"];
  const status = "if (-not $?) { exit 1 }";
  const clixml = "native stderr\r\n#< CLIXML\r\n<Objs Version=\"1.1.0.1\" xmlns=\"http://schemas.microsoft.com/powershell/2004/04\">" +
    "<Obj S=\"progress\" RefId=\"0\"><TN RefId=\"0\"><T>System.Management.Automation.PSCustomObject</T></TN><MS><PR N=\"Record\"><AV>Preparing modules</AV></PR></MS></Obj>" +
    "<S S=\"Error\">$ErrorActionPreference = 'Stop'_x000D__x000A_</S><S S=\"Error\">Set-Location Beichen:_x000D__x000A_</S>" +
    "<S S=\"Error\">Write-Error 中文 &amp; &lt;x&gt; snake_x005F_x000D_case_x000D__x000A_</S>" +
    `<S S="Error">${status} : boom_x000D__x000A_</S><S S="Error">At line:3 char:1_x000D__x000A_</S>` +
    "<S S=\"Warning\">careful_x000D__x000A_</S></Objs>";
  assert.equal(decodePowerShellStreams(clixml, { lineOffset: 2, hidden: [...prefix, status] }),
    "native stderr\r\nWrite-Error 中文 & <x> snake_x000D_case : boom\r\nAt line:1 char:1\r\ncareful\r\n");
  // Plain text and text without CLIXML pass through unchanged.
  assert.equal(decodePowerShellStreams("plain\r\n", { lineOffset: 5 }), "plain\r\n");
  assert.equal(decodePowerShellStreams(""), "");
});
