import { KeyValue } from "@earendil-works/elanor-react";
import styles from "./page.module.css";

/** Names and values of an email, those with a value only. */
export function MailFacts({ facts }: { readonly facts: readonly (readonly [name: string, value: string])[] }) {
	return (
		<KeyValue.Grid>
			{facts
				.filter(([, value]) => value !== "")
				.flatMap(([name, value]) => [
					<KeyValue.Key key={name}>{name}</KeyValue.Key>,
					<KeyValue.Value className={styles.value} key={`${name}:`}>
						{value}
					</KeyValue.Value>,
				])}
		</KeyValue.Grid>
	);
}

/** An email's text, as text: no link in it opens and no picture loads. */
export function MailText({ text }: { readonly text: string }) {
	return (
		<div className={styles.text} data-agentmailbox-text="">
			{text}
		</div>
	);
}
