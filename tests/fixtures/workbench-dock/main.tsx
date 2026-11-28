import React from "react";
import { createRoot } from "react-dom/client";
import { createDockGroup, createDockSplit, DockWorkspace } from "../../../src/workbench-dock/DockWorkspace.tsx";
const initial = createDockSplit("root", "inline", .5, createDockGroup("left", ["files"]), createDockGroup("right", ["editor", "terminal"]));
function Content({ id }: { id: string }) { return <div data-dock-scroll={`${id}-scroll`} style={{ height: 500, overflow: "auto" }}><div style={{ height: 1800 }}><button data-dock-focus={`${id}-focus`}>{id} content</button></div></div>; }
createRoot(document.getElementById("root")!).render(<DockWorkspace scope="qa-profile" initial={initial} panes={[
  { id: "files", title: "Files", content: <Content id="files" />, minWidth: 110 },
  { id: "editor", title: "Editor", content: <Content id="editor" /> },
  { id: "terminal", title: "Terminal", content: <Content id="terminal" /> },
]} />);
