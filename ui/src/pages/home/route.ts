import { defineSolidPage } from "../../app-route-types.tsx";

export const page = defineSolidPage("home", () =>
  import("./home-page.tsx").then((module) => module.HomePage),
);
