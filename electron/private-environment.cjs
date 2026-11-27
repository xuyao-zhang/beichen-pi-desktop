"use strict";

const WEB_ENVIRONMENT = /^BEICHEN_WEB_/i;
const WEB_CREDENTIAL = /^BEICHEN_WEB_SEARXNG_AUTH_([A-Z0-9_]{1,54})$/;

function privateWebEnvironment(name) {
  return WEB_ENVIRONMENT.test(name);
}

function takeDesktopWebCredentials(environment) {
  const values = new Map();
  for (const name of Object.keys(environment)) {
    if (!privateWebEnvironment(name)) continue;
    const match = WEB_CREDENTIAL.exec(name);
    if (match && typeof environment[name] === "string") values.set(match[1], environment[name]);
    delete environment[name];
  }
  return { aliases: () => [...values.keys()].sort(), read: (alias) => values.get(alias) };
}

module.exports = { privateWebEnvironment, takeDesktopWebCredentials };
