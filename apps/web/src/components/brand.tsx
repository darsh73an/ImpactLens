import { Icon } from "./dashboard/icons";

export function Brand() {
  return (
    <a className="wordmark" href="/" aria-label="ImpactLens home">
      <span className="brand-mark">
        <Icon name="lens" />
      </span>
      <span>
        Impact<span className="wordmark-emphasis">Lens</span>
      </span>
    </a>
  );
}

export function ImpactDiagram() {
  return (
    <div className="impact-diagram" aria-hidden="true">
      <div className="diagram-pin">
        <Icon name="branch" /> Base
      </div>
      <div className="diagram-pin">
        <Icon name="branch" /> Head
      </div>
      <span className="diagram-connection" />
      <div className="diagram-origin">
        <Icon name="compare" />
      </div>
      <span className="diagram-connection" />
      <div className="diagram-output">
        <Icon name="graph" /> Dependencies
      </div>
      <div className="diagram-output">
        <Icon name="shield" /> Risk
      </div>
      <div className="diagram-output">
        <Icon name="tests" /> Tests
      </div>
    </div>
  );
}
