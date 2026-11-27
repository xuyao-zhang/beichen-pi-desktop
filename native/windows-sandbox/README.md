# Windows command isolation

The helper runs commands in an AppContainer and assigns the suspended process to a Windows Job Object before resume. It verifies the effective AppContainer SID and empty capability list. The job retains descendants and terminates them on cancellation or handle close. The supervisor monitors the owning application's process lifetime.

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
| `run({workspaceId, executable, args, signal})` | Resolves an existing managed ID and starts one command. Returns `{runId, result, cancel}`. |
| `cancel(runId)` | Requests cancellation of the associated running Job Object. |

Only owned regular files and directories pass workspace preflight. Junctions, symbolic links, and multiply linked files are rejected. The command can use a system executable or a program stored in its disposable workspace. The helper provides a fresh environment and exposes the owned paths through `BEICHEN_SANDBOX_WORKSPACE` and `BEICHEN_SANDBOX_TEMP`. Windows can redirect standard AppContainer profile variables to OS-managed locations. The child gets closed stdin and separate stdout and stderr. The result reports exit code, cancellation, restricted-process evidence and output size. Each result stream retains up to 8 MiB and explicitly flags truncation.

Each run has a unique ephemeral AppContainer profile. The supervisor removes its access grants and deletes the profile. Confirmation removes the app-owned launch receipt. A later run on the same disposable workspace can recover a stale receipt after supervisor exit. The owned work and scratch directories remain usable for subsequent commands. Direct execution against an existing checkout requires a separate managed Worktree binding with independently verified path ownership.

The Windows tests grant read/write access to disposable fixtures, verify an outside canary remains intact, compare a reachable host loopback connection against the restricted process, and observe real child and descendant PIDs after cancellation. The AppContainer can access OS resources granted to its token. [AppContainer isolation](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation), [mandatory integrity control](https://learn.microsoft.com/en-us/windows/win32/secauthz/mandatory-integrity-control), [AppContainer capabilities](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-security_capabilities), [Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects).
