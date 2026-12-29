export type RuntimeStatus = {
  node: boolean;
  python: boolean;
  pythonReady: boolean;
  bundledNode?: boolean;
  bundledPython?: boolean;
  nodePath?: string | null;
  pythonPath?: string | null;
};

export type RuntimeProgress = {
  stage: string;
  message: string;
  detail?: string;
};

/** Which install steps are still required. An API that is already up does not
 * ask for Python again. */
export function runtimeGaps(
  status: RuntimeStatus | null,
  apiOnline: boolean,
) {
  if (!status) return { node: false, python: false, packages: false };
  return {
    node: !status.node,
    python: !apiOnline && !status.python,
    packages: !apiOnline && status.python && !status.pythonReady,
  };
}

export function runtimeModeSummary(status: RuntimeStatus | null): "bundled" | "partial" | "external" {
  if (!status) return "external";
  if (status.bundledPython && status.bundledNode) return "bundled";
  if (status.bundledPython || status.bundledNode) return "partial";
  return "external";
}
