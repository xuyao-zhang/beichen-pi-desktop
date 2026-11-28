import { useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkbenchDevServerPicker } from "../../../src/WorkbenchDevServerPicker";
import type { WorkbenchDevDiscoveryApi } from "../../../electron/browser-discovery/contracts";

declare global {
  interface Window {
    fixtureDiscovery: WorkbenchDevDiscoveryApi;
  }
}

function Fixture() {
  const [address, setAddress] = useState("");
  return <main>
    <label>Preview address<input type="url" value={address} onChange={(event) => setAddress(event.currentTarget.value)} /></label>
    <WorkbenchDevServerPicker api={window.fixtureDiscovery} scopeKey="fixture" locale="en" onSelect={setAddress} />
  </main>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
