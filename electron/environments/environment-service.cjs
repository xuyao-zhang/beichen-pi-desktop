"use strict";

const { createEnvironmentHost } = require("./host.cjs");
const { createLocalEnvironment } = require("./local.cjs");
const { createManagedEnvironmentScope } = require("./managed.cjs");
const { createSshEnvironment } = require("./ssh.cjs");
const { createWslEnvironment } = require("./wsl.cjs");
const { createContainerEnvironment } = require("./container.cjs");

function createExecutionEnvironmentService(options) {
  const host = createEnvironmentHost();
  const managed = createManagedEnvironmentScope(options);
  const local = createLocalEnvironment({ ...options, host, managed });
  const ssh = createSshEnvironment({ ...options, host });
  const wsl = createWslEnvironment({ ...options, host, managed });
  const container = createContainerEnvironment({ ...options, host, managed });
  async function capabilities(scope = {}) {
    const [observed, localState] = await Promise.all([host.inspect(), local.capabilities(scope)]);
    return { ...observed, local: localState };
  }
  return Object.freeze({ capabilities, local, wsl, container, ssh, withPortableWorkspaceLease: managed.withLease });
}

module.exports = { createExecutionEnvironmentService };
