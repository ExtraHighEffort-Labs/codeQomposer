import type { ReactNode } from "react";
import { ConsoleEngraving } from "./ConsoleEngraving";
import { ProjectSlip } from "./ProjectSlip";

interface BodyProps {
  main: ReactNode;
  detailTitle: ReactNode;
  detailEnd?: ReactNode;
  detail: ReactNode;
  actionTitle: ReactNode;
  actionEnd?: ReactNode;
  actions: ReactNode;
}

interface HeadingProps {
  title: string;
  subtitle: string;
  tools?: ReactNode;
}

export function UsageStageHeading(props: HeadingProps) {
  return (
    <header data-uc-heading="">
      <ConsoleEngraving />
      <div data-uc-caption="">
        <h2>{props.title}</h2>
        <p>{props.subtitle}</p>
      </div>
      {props.tools && <div data-uc-tools="">{props.tools}</div>}
    </header>
  );
}

export function UsageStageBody(props: BodyProps) {
  return (
    <>
      <div data-uc-display="">{props.main}</div>
      <div data-uc-dock="">
        <ProjectSlip />
        <section data-uc-section="detail">
          <header>
            <h2>{props.detailTitle}</h2>
            {props.detailEnd}
          </header>
          <div data-uc-content="">{props.detail}</div>
        </section>
        <section data-uc-section="actions">
          <header>
            <h2>{props.actionTitle}</h2>
            {props.actionEnd}
          </header>
          <div data-uc-content="">{props.actions}</div>
        </section>
      </div>
    </>
  );
}

export function UsageStage(props: HeadingProps & BodyProps) {
  return (
    <div data-uc-stage="">
      <UsageStageHeading title={props.title} subtitle={props.subtitle} tools={props.tools} />
      <UsageStageBody {...props} />
    </div>
  );
}
