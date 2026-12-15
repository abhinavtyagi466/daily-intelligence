import { HandCoins } from "lucide-react";
import Link from "next/link";
import { fundingRoundLabels, type Story } from "@/lib/story-schema";
import { MobileDetails } from "./mobile-layout";
import { EmptyFeed, formatUsd, indianDate, storyDate } from "./research-feed";

type StartupStory = Story & { ai_profile: Extract<NonNullable<Story["ai_profile"]>, { kind: "startup" }> };

const isStartup = (story: Story): story is StartupStory => story.ai_profile?.kind === "startup";

/** Largest disclosed raises among saved startups, as a horizontal bar list. */
export function TopRaises({ stories }: { stories: Story[] }) {
  const raises = stories.filter(isStartup).filter((story) => story.ai_profile.startup.funding.amount_usd);
  if (!raises.length) return null;
  const max = Math.max(...raises.map((story) => story.ai_profile.startup.funding.amount_usd ?? 0));
  return (
    <section className="panel" aria-labelledby="top-raises-title">
      <div className="panel-heading">
        <h2 id="top-raises-title"><HandCoins size={17} /> Largest disclosed raises</h2>
        <span className="muted">USD, as reported</span>
      </div>
      <ul className="raise-bars">
        {raises.map((story) => {
          const { company, funding, sector } = story.ai_profile.startup;
          return (
            <li key={story.id}>
              <div>
                <Link href={`/stories/${story.id}`} prefetch={false}>{company}</Link>
                <span className="muted">{fundingRoundLabels[funding.round]} · {sector}</span>
                <strong>{formatUsd(funding.amount_usd)}</strong>
              </div>
              <div className="bar-track" aria-hidden="true"><span style={{ width: `${(funding.amount_usd ?? 0) / max * 100}%` }} /></div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function StartupCards({ stories, query }: { stories: Story[]; query?: string }) {
  const startups = stories.filter(isStartup);
  if (!startups.length) return <EmptyFeed query={query} kind="startup" />;
  return (
    <ul className="feed startup-cards">
      {startups.map((story) => {
        const { startup } = story.ai_profile;
        const { funding } = startup;
        return (
          <li key={story.id}>
            <div className="feed-meta">
              <span className="domain-tag">{startup.sector}</span>
              <span>{fundingRoundLabels[funding.round]}</span>
              {funding.announced_on && <time dateTime={funding.announced_on}>{indianDate.format(new Date(funding.announced_on))}</time>}
              {startup.hq && <span>{startup.hq}</span>}
            </div>
            <div className="startup-heading">
              <h3><Link href={`/stories/${story.id}`} prefetch={false}>{startup.company}</Link></h3>
              <strong className="funding-amount">{formatUsd(funding.amount_usd)}</strong>
            </div>
            <p>{story.summary}</p>
            <MobileDetails label="Product, customers and backers">
            <dl className="startup-facts">
              <div><dt>Idea</dt><dd>{startup.idea}</dd></div>
              <div><dt>Product</dt><dd>{startup.product}</dd></div>
              <div><dt>Problem solved</dt><dd>{startup.problem_solved}</dd></div>
            </dl>
            {(() => {
              const gtm = startup.go_to_market;
              const facts = [["First customer", gtm?.first_customer], ["Used before", gtm?.replaced], ["Reached by", gtm?.channel]].filter(([, value]) => value);
              if (!facts.length && !gtm?.open_questions?.length) return null;
              return (
                <div className="gtm-block">
                  <h4>First customer</h4>
                  {facts.length > 0 && <dl className="startup-facts">
                    {facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
                  </dl>}
                  {gtm?.open_questions?.length ? <p className="muted"><strong>Still open:</strong> {gtm.open_questions.join("; ")}</p> : null}
                </div>
              );
            })()}
            {(funding.lead_investors?.length || funding.total_raised_usd) ? (
              <p className="muted">
                {funding.lead_investors?.length ? `Led by ${funding.lead_investors.join(", ")}. ` : ""}
                {funding.total_raised_usd ? `Total raised ${formatUsd(funding.total_raised_usd)}.` : ""}
              </p>
            ) : null}
            </MobileDetails>
            <div className="feed-bottom">
              <span>{storyDate(story)}</span>
              {startup.website && <a href={startup.website} target="_blank" rel="noreferrer">Website</a>}
              <a href={story.canonical_url} target="_blank" rel="noreferrer">Funding announcement</a>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
