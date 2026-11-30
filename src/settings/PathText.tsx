/** A folder path truncated in the middle: the drive and the last folder stay visible, the full path is the tooltip. */
export function PathText({ path }: { path: string }) {
  const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  const head = cut > 0 ? path.slice(0, cut) : path;
  const tail = cut > 0 ? path.slice(cut) : "";
  return (
    <code className="wb-setting-path" title={path}>
      <span className="wb-setting-path-head">{head}</span>
      {tail ? <span className="wb-setting-path-tail">{tail}</span> : null}
    </code>
  );
}
