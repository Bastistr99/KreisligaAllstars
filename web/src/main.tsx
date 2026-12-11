import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/archivo/wdth.css";
import "./styles.css";
import { App } from "./App";
import { createApi } from "./lib/api";

createApi().then((api) => {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App api={api} />
    </React.StrictMode>,
  );
});
