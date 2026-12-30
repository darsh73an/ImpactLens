import type { ComponentProps, ReactNode } from "react";

import { Icon } from "./dashboard/icons";

export function Feedback({
  icon,
  title,
  children,
  loading = false,
}: {
  icon: ComponentProps<typeof Icon>["name"];
  title: string;
  children?: ReactNode;
  loading?: boolean;
}) {
  return (
    <div className="feedback" role={loading ? "status" : undefined}>
      <span className="feedback-icon">
        <Icon name={icon} spinning={loading} />
      </span>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
    </div>
  );
}
