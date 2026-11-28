# Windows command isolation

The helper runs commands in an AppContainer and assigns the suspended process to a Windows Job Object before resume. It verifies the effective AppContainer SID and the exact capabilities for the selected network policy. The job retains descendants and terminates them on cancellation or handle close. The supervisor monitors the owning application's process lifetime.

The verified host runs Windows x64 build 26200 and Node 24.19.0. Building requires the Microsoft-signed .NET Framework x64 compiler at `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`. The build and disposable tests run as the current Windows user.

```powershell
.\tools\build-windows-sandbox.ps1
node --test tests/windows-sandbox.test.mjs
```

The build places `beichen-windows-sandbox.exe` in the ignored `output/native` directory and prints its SHA-256. Pass that trusted executable as `helperPath` to `createSandboxRunner({stateDir, helperPath})` in `electron/sandbox/windows-sandbox.cjs`. `stateDir` is private application storage.

| Method | Contract |
| --- | --- |
| `getCapabilities()` | Starts an actual restricted, disposable process once and reports availability. |
| `createWorkspace()` | Creates a new app-owned work area and returns `{workspaceId, cwd, temporaryDir}`. |
| `run({workspaceId, executable, args, signal, network})` | Resolves an existing managed ID and starts one command. Returns `{runId, result, cancel}`. |
| `cancel(runId)` | Requests cancellation of the associated running Job Object. |

Only owned regular files and directories pass workspace preflight. Junctions, symbolic links, and multiply linked files are rejected. The command can use a system executable or a program stored in its disposable workspace. The helper provides a fresh environment and exposes the owned paths through `BEICHEN_SANDBOX_WORKSPACE` and `BEICHEN_SANDBOX_TEMP`. Windows can redirect standard AppContainer profile variables to OS-managed locations. The child gets closed stdin and separate stdout and stderr. The result reports exit code, cancellation, restricted-process evidence and output size. Each result stream retains up to 8 MiB and explicitly flags truncation.

Each run has a unique ephemeral AppContainer profile. The supervisor removes its access grants and deletes the profile. Confirmation removes the app-owned launch receipt. Capability probing and subsequent runs also recover stale, app-owned receipts. The owned work and scratch directories remain usable for subsequent commands.

## Managed Git Worktrees

The host can pass `managedWorktrees: {root, status}` when constructing the runner. Use the app's private `git-worktrees` root and its Worktree service's `status({workspaceId})` resolver. The runner independently verifies the actual Git root, directory identity and branch registration. `runManaged({workspaceId, relativeCwd, executable, args, signal})` uses the real Worktree or its validated relative subdirectory as the host process's working directory. The scratch directory, identity receipt and profile remain separate.

A Windows-native identity handle pins the root while the helper records and applies the temporary integrity grant. Normal completion and crash recovery restore the prior effective mandatory label and remove the run's unique ACE. A SQLite write lease serializes this process across application instances. The runner rejects candidates with protected or nonstandard root integrity policies and rejects reparse points and hard links before granting access. Managed label and discretionary ACL verification are limited to app-owned Git Worktrees.

The linked Worktree's Git metadata can live outside the lowbox's write boundary. Read or mutation of shared Git metadata should go through the trusted Worktree service with its own path and approval checks. The command runner exposes a scoped child process and never dispatches host-level Git or file actions on its behalf.

The Windows tests grant read/write access to disposable fixtures, verify an outside canary remains intact, compare a reachable host loopback connection against the restricted process, and observe real child and descendant PIDs after cancellation. Separate tests use a disposable Git repository to check physical subdirectory execution, original checkout preservation and managed ACL restoration across normal and abruptly stopped runs. The AppContainer can access OS resources granted to its token. [AppContainer isolation](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation), [mandatory integrity control](https://learn.microsoft.com/en-us/windows/win32/secauthz/mandatory-integrity-control), [AppContainer capabilities](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-security_capabilities), [Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects).

## Interactive Windows terminal

The managed terminal attaches Windows ConPTY to the same verified AppContainer and kill-on-close Job Object used for managed PowerShell. A terminal retains its Windows process and input state while the owning application is alive. The child receives a pseudoconsole, and the broker uses separate private streams for lifecycle receipts. No network capabilities are assigned.

ConPTY requires Windows 10 version 1809 or later. The compiled helper and broker also require the existing Windows x64 sandbox prerequisites. The broker holds one isolation lease per managed Git Worktree while the terminal is active. Terminals in separate managed Worktrees can run concurrently. Worktree ACLs and the AppContainer profile are restored through the existing verified cleanup path.

[Microsoft ConPTY host and process guidance](https://learn.microsoft.com/en-us/windows/console/creating-a-pseudoconsole-session)

## Network policy

The trusted host selects `network: "blocked"` or `network: "internet-client"` for each `run` or `runManaged` request. Omission selects `blocked`. Only a current, explicit app approval should supply `internet-client`. Hook envelopes and interactive terminals require `blocked`.

Blocked runs require zero capability SIDs. An opted-in run requires exactly one enabled SID, `S-1-15-3-1`, the Windows Internet client capability. The verified result returns `network`, `capabilityCount`, and `networkCapabilitySid` for the app execution audit. Both policies use the same verified filesystem and process lifetime. The launcher grants zero private-network or Internet-server capabilities and makes no firewall or loopback exemption changes. [Windows capability SID constants](https://learn.microsoft.com/en-us/windows/win32/secauthz/capability-sid-constants), [Windows AppContainer launch](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer), [Windows token capability attributes](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-token_groups).

`getNetworkCapabilities()` verifies both token shapes using disposable children with no network traffic. Actual Internet reachability also depends on host policy and connectivity. Setting `BEICHEN_QA_NATIVE_PUBLIC_HEAD=1` when running `node --test tests/windows-sandbox.test.mjs` adds a bounded public HTTPS HEAD comparison against `https://example.com/` using the operating system's curl and a disposable managed Worktree.
