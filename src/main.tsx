import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/tokens.css";
import "./styles/island.css";
import "./styles/detach-stage.css";
import { App } from "./App";
import { DetachStage } from "./components/DetachStage";

const isDetachWindow = new URLSearchParams(window.location.search).get("window") === "detach";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isDetachWindow ? <DetachStage /> : <App />}
  </React.StrictMode>
);
