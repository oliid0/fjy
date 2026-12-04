import { useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";

import type { Visualization } from "@fcboard/fcboard/visualizationRuntime";

const palette = [
  "#2563eb",
  "#c2410c",
  "#137b66",
  "#8338a4",
  "#a62462",
  "#615506",
  "#247696",
  "#525973",
];

const VoteChart = ({
  spec,
  label,
}: {
  spec: Visualization["spec"];
  label: string;
}) => {
  const chart = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const serialized = JSON.stringify(spec);
  useEffect(() => {
    const container = chart.current!;
    const target = document.createElement("div");
    container.replaceChildren(target);
    let live = true;
    let dispose: (() => void) | undefined;
    setFailed(false);
    void import("@fcboard/fcboard/visualizationRuntime")
      .then(({ createVisualizationView }) =>
        createVisualizationView(target, {
          mode: "vega-lite",
          spec: JSON.parse(serialized),
        }),
      )
      .then((view) => {
        if (live) {
          dispose = () => view.finalize();
        } else {
          view.finalize();
        }
      })
      .catch(() => {
        if (live) {
          setFailed(true);
        }
      });
    return () => {
      live = false;
      dispose?.();
      target.remove();
    };
  }, [serialized]);
  return (
    <div className="fc-vote-chart">
      <div ref={chart} role="img" aria-label={label} />
      {failed && <p role="alert">{t("fcboard.vote_chart_failed")}</p>}
    </div>
  );
};

export const VoteResults = ({
  options,
  counts,
}: {
  options: string[];
  counts: number[];
}) => {
  const data = options.map((label, index) => ({
    id: index + 1,
    label,
    count: counts[index] ?? 0,
  }));
  const total = data.reduce((sum, row) => sum + row.count, 0);
  const highest = Math.max(...data.map(({ count }) => count));
  const lowest = Math.min(...data.map(({ count }) => count));
  const color = {
    field: "id",
    type: "nominal",
    scale: {
      domain: data.map(({ id }) => id),
      range: palette.slice(0, data.length),
    },
    legend: null,
  };
  const describe = (count: number) => ({
    options: data
      .filter((row) => row.count === count)
      .map((row) => row.label)
      .join(" / "),
    percent: new Intl.NumberFormat(undefined, {
      style: "percent",
      maximumFractionDigits: 1,
    }).format(count / total),
  });
  return (
    <section className="fc-vote-results" aria-label={t("fcboard.vote_results")}>
      <VoteChart
        label={t("fcboard.vote_results")}
        spec={{
          width: 390,
          height: { step: 27 },
          padding: { left: 5, right: 32, top: 4, bottom: 4 },
          data: { values: data },
          config: { view: { stroke: null } },
          encoding: {
            y: {
              field: "id",
              type: "ordinal",
              axis: { title: null, ticks: false, domain: false },
            },
            x: {
              field: "count",
              type: "quantitative",
              scale: { domain: [0, Math.max(1, highest)] },
              axis: null,
            },
          },
          layer: [
            { mark: { type: "bar", cornerRadiusEnd: 3 }, encoding: { color } },
            {
              mark: {
                type: "text",
                align: "left",
                baseline: "middle",
                dx: 6,
                fontSize: 13,
              },
              encoding: {
                text: { field: "count", type: "quantitative", format: "d" },
              },
            },
          ],
        }}
      />
      <ol className="fc-vote-legend">
        {data.map(({ id, label, count }) => (
          <li key={id}>
            <span
              style={{ backgroundColor: palette[id - 1] }}
              aria-hidden="true"
            />
            <span>
              {id}. {label}
            </span>
            <span className="visually-hidden">
              {t("fcboard.remotePages.votes", { number: count })}
            </span>
          </li>
        ))}
      </ol>
      {total === 0 ? (
        <p role="status">{t("fcboard.vote_no_ballots")}</p>
      ) : (
        <>
          <VoteChart
            label={t("fcboard.vote_share")}
            spec={{
              width: 220,
              height: 180,
              data: { values: data },
              view: { stroke: null },
              mark: { type: "arc", outerRadius: 80 },
              encoding: {
                theta: { field: "count", type: "quantitative" },
                color,
                order: { field: "id", type: "ordinal" },
              },
            }}
          />
          <p>{t("fcboard.vote_highest", describe(highest))}</p>
          <p>{t("fcboard.vote_lowest", describe(lowest))}</p>
        </>
      )}
    </section>
  );
};
