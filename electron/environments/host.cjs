"use strict";

const path = require("node:path");
const os = require("node:os");
const { cleanEnvironment, firstTrustedExecutable, startProcess, windowsOutput } = require("./process.cjs");

const MISSING = (reason) => ({ state: "missing", verified: false, reason });
const DETECTED = (details = {}) => ({ state: "detected", verified: false, ...details });

function platformExecutables() {
  if (process.platform === "win32") {
    const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
    const programs = process.env.ProgramW6432 || process.env.ProgramFiles || "C:\\Program Files";
    return {
      wsl: [path.join(system, "wsl.exe")], ssh: [path.join(system, "OpenSSH", "ssh.exe")],
      docker: [path.join(programs, "Docker", "Docker", "resources", "bin", "docker.exe")],
      podman: [path.join(programs, "RedHat", "Podman", "podman.exe")],
    };
  }
  return {
    ssh: ["/usr/bin/ssh"], docker: ["/usr/bin/docker", "/usr/local/bin/docker", "/opt/homebrew/bin/docker"],
    podman: ["/usr/bin/podman", "/usr/local/bin/podman", "/opt/homebrew/bin/podman"],
    bwrap: ["/usr/bin/bwrap", "/usr/local/bin/bwrap"],
    seatbelt: ["/usr/bin/sandbox-exec"],
  };
}

function wslDistributions(value) {
  const result = [];
  for (const line of value.split(/[\r\n]+/)) {
    const match = /^\s*(\*)?\s*(.*?)\s{2,}[^\r\n]{1,30}?\s{2,}([12])\s*$/u.exec(line);
    if (!match) continue;
    const [, selected, name, version] = match;
    if (!name || name.length > 120 || name.startsWith("-") || /[\u0000-\u001f\u007f]/u.test(name) || result.some((item) => item.name === name)) continue;
    result.push({ name, version: Number(version), default: Boolean(selected) });
  }
  return result.slice(0, 32);
}

function createEnvironmentHost() {
  const candidates = platformExecutables();
  const executable = (name) => firstTrustedExecutable(candidates[name] ?? []);
  const inspectCommand = async (command, args) => {
    const file = await executable(command);
    if (!file) return undefined;
    const result = await startProcess({ executable: file, args, env: cleanEnvironment(), limit: 64 * 1024 }).result;
    if (result.code !== 0 || result.reason) return { file, observed: false, output: windowsOutput(Buffer.concat([result.stdout, result.stderr])) };
    return { file, observed: true, output: windowsOutput(Buffer.concat([result.stdout, result.stderr])) };
  };

  async function inspectWsl() {
    if (process.platform !== "win32") return MISSING("windows-required");
    const wsl = await inspectCommand("wsl", ["--list", "--verbose"]);
    const distributions = wsl?.observed ? wslDistributions(wsl.output) : [];
    return distributions.length ? DETECTED({ distributions }) : MISSING(wsl ? "no-wsl-distributions-observed" : "wsl-launcher-not-installed");
  }

  async function inspect() {
    const [ssh, docker, podman, wsl] = await Promise.all([
      inspectCommand("ssh", ["-V"]), inspectCommand("docker", ["--version"]), inspectCommand("podman", ["--version"]),
      inspectWsl(),
    ]);
    const clients = [
      ["docker", docker, /\bDocker version ([\da-z.+-]+)\b/i], ["podman", podman, /\bpodman version ([\da-z.+-]+)\b/i],
    ].filter(([, found]) => found?.observed).map(([engine, found, pattern]) => ({ engine, version: pattern.exec(found.output)?.[1] }));
    return {
      host: { platform: process.platform, arch: process.arch, release: os.release() },
      wsl,
      container: clients.length ? DETECTED({ clients }) : MISSING("local-container-client-not-installed"),
      ssh: ssh?.observed ? DETECTED({ version: /\b(OpenSSH[\w.]+(?:_for_Windows)?_[\w.]+)\b/.exec(ssh.output)?.[1] ??
        /\b(OpenSSH_[\w.]+)\b/.exec(ssh.output)?.[1], reason: "trusted-host-and-remote-probe-required" }) : MISSING("openssh-client-not-installed"),
    };
  }

  return { inspect, inspectWsl, executable };
}

module.exports = { createEnvironmentHost, wslDistributions };
