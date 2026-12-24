/**
 * `tactiql agents`: prints the guide for agents, or one topic of it.
 */
import { findTopic, TOPIC_NAMES, TOPICS, didYouMean, nearestNames } from '@tactiql/compiler';
import { agentGuide, fullGuide, topicAlone, topicList } from './guide.ts';

/** `tactiql agents [topic] [--topics | --all]`. */
export function agents(args: string[], options: { topics?: boolean | undefined; all?: boolean | undefined }, form: string): number {
  if (options.all) {
    process.stdout.write(fullGuide(form));
    return 0;
  }
  if (options.topics) {
    process.stdout.write(topicList());
    return 0;
  }
  if (!args.length) {
    process.stdout.write(agentGuide(form));
    return 0;
  }
  const topic = findTopic(args.join(' '));
  if (!topic) {
    // A usage problem, as an unknown code or operation name.
    const typed = args.join(' ').trim().toLowerCase().replace(/[\s_]+/g, '-');
    const nearest = [...new Set(nearestNames(typed, TOPIC_NAMES.flatMap((name) => [name, ...TOPICS[name].aliases]))
      .map((name) => findTopic(name)!))].sort();
    console.error(`No topic "${args.join(' ')}".${didYouMean(nearest)} The topics:`);
    process.stdout.write(topicList());
    return 2;
  }
  process.stdout.write(topicAlone(topic, form));
  return 0;
}
