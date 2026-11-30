// Driving the kit select (MenuSelect / PaneSelect) from a desktop test. The control is a button (`.wb-select`, its current
// value in data-value) that opens the one menu; each row is `[data-menu-item="option:<value>"]`. These expressions are
// evaluated in the page and are safe to repeat: use them inside `until(...)` until they return true.
const quote = (value) => JSON.stringify(value);

/** Open the select at `selector` and click the row for `value`; true once the select shows that value. */
exports.pickExpression = (selector, value) => `(() => {
  const button = document.querySelector(${quote(selector)});
  if (!button || button.disabled) return false;
  if (button.dataset.value === ${quote(value)}) return true;
  const item = [...document.querySelectorAll("[data-menu-item]")].find((node) => node.dataset.menuItem === "option:" + ${quote(value)});
  if (item) item.click();
  else if (button.getAttribute("aria-expanded") !== "true") button.click();
  return false;
})()`;

/** The value the select at `selector` shows, or null when it is not there. */
exports.valueExpression = (selector) => `(document.querySelector(${quote(selector)})?.dataset.value ?? null)`;

/** The labels of the select's rows (it opens the menu, reads it and closes it again). */
exports.optionLabelsExpression = (selector) => `(async () => {
  const button = document.querySelector(${quote(selector)});
  if (!button) return [];
  if (button.getAttribute("aria-expanded") !== "true") button.click();
  await new Promise((resolve) => setTimeout(resolve, 150));
  const labels = [...document.querySelectorAll("[data-menu-item^='option:']")].map((node) => node.textContent.trim());
  if (button.getAttribute("aria-expanded") === "true") button.click();
  return labels;
})()`;

/** True when the select has a row for `value` (it opens the menu, looks and closes it again). */
exports.hasOptionExpression = (selector, value) => `(async () => {
  const button = document.querySelector(${quote(selector)});
  if (!button) return false;
  if (button.getAttribute("aria-expanded") !== "true") button.click();
  await new Promise((resolve) => setTimeout(resolve, 150));
  const found = [...document.querySelectorAll("[data-menu-item]")].some((node) => node.dataset.menuItem === "option:" + ${quote(value)});
  if (button.getAttribute("aria-expanded") === "true") button.click();
  return found;
})()`;
