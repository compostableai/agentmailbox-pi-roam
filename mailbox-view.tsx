// A mailbox: connecting it, what came in, and one email.

import {
	Button,
	ButtonLink,
	CopyButton,
	Heading,
	Link,
	Notice,
	Stack,
	Strong,
	Text,
} from "@earendil-works/elanor-react";
import {
	ArrowBackIcon,
	ErrorLine,
	RefreshIcon,
	type RouteShape,
	RowList,
	type ThingViewProps,
	useAction,
	useLinks,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { Email, Headline, MailboxKind } from "./contract.ts";
import { KeysForm } from "./keys-form.tsx";
import { MailFacts, MailText } from "./mail-parts.tsx";
import { messages } from "./messages.ts";
import styles from "./page.module.css";

const SIGN_UP = "https://signup.agentmailbox.to/?ref=pi-roam";
const CREDENTIALS = "https://agentmailbox.to/credentials/";

/** How many emails the server keeps for this list. */
const NEWEST = 50;

export const MAILBOX_READ = ["address", "trouble", "inbox", "asks", "starts"] as const;

/** The open email's id, or "" for the list. */
export const EmailRoute: RouteShape<string> = {
	parse: (segments) => (segments.length > 1 ? undefined : { value: segments[0] ?? "", inner: [] }),
	format: (email) => (email === "" ? [] : [email]),
};

type Props = ThingViewProps<typeof MailboxKind, typeof MAILBOX_READ, string>;
type Held = Props["held"];

export function MailboxScreen({ held, route, workspace, thing }: Props) {
	const settings = useLinks().href({ kind: "thing", workspace, thing }, { kind: "settings" });
	const { address, ...rest } = held.data;
	return (
		<div className={styles.screen}>
			{address === null ? (
				<Connect held={held} />
			) : route.value === "" ? (
				<Inbox data={{ address, ...rest }} held={held} onOpen={(email) => route.go(email)} settings={settings} />
			) : (
				<OneEmail held={held} id={route.value} key={route.value} onBack={() => route.go("")} />
			)}
		</div>
	);
}

function Connect({ held }: { readonly held: Held }) {
	const { t } = useMessages(messages);
	const { manage } = held.can;
	if (manage === undefined) return <Text>{t("connectOthers")}</Text>;
	return (
		<Stack align="stretch" gap="large">
			<Heading level={2}>{t("connectTitle")}</Heading>
			<ol className={styles.steps}>
				<li>
					<Link href={SIGN_UP} rel="noreferrer" target="_blank">
						{t("connectMake")}
					</Link>
				</li>
				<li>
					<Link href={CREDENTIALS} rel="noreferrer" target="_blank">
						{t("connectFind")}
					</Link>
					<Text className={styles.quiet}>{t("connectWhere")}</Text>
				</li>
				<li>{t("connectPaste")}</li>
			</ol>
			<KeysForm connect={(keys, ctx) => manage.connect(keys, ctx)} />
		</Stack>
	);
}

function Inbox({
	data: { address, trouble, inbox, asks, starts },
	held,
	settings,
	onOpen,
}: {
	readonly data: Held["data"] & { readonly address: string };
	readonly held: Held;
	readonly settings: string;
	readonly onOpen: (email: string) => void;
}) {
	const { t } = useMessages(messages);
	const { approve } = held.can;
	const action = useAction(held);
	return (
		<Stack align="stretch" gap="medium">
			<Stack align="center" direction="row" gap="small" wrap="wrap">
				<Heading className={styles.value} level={2}>
					{address}
				</Heading>
				<CopyButton aria-label={t("copyAddress")} value={address} />
				{approve === undefined ? null : (
					<Button
						hierarchy="tertiary"
						iconStart={<RefreshIcon />}
						onClick={() => void action.run((ctx) => approve.look(ctx))}
						pending={action.pending}
					>
						{t("look")}
					</Button>
				)}
				<ButtonLink hierarchy="tertiary" href={settings}>
					{t("settings")}
				</ButtonLink>
			</Stack>
			<Text className={styles.quiet}>
				{asks ? t("agentsAsk") : t("agentsSend")} {starts === null ? null : t("agentsStart", starts.from.length)}
			</Text>
			{trouble === null ? null : <Problem words={trouble} />}
			<ErrorLine text={action.error} />
			{inbox.length === 0 ? (
				<Text className={styles.quiet}>{t("empty")}</Text>
			) : (
				<RowList>
					{inbox.map((email) => (
						<Row email={email} key={email.id} onOpen={() => onOpen(email.id)} />
					))}
				</RowList>
			)}
			{inbox.length < NEWEST ? null : <Text className={styles.quiet}>{t("newest", NEWEST)}</Text>}
		</Stack>
	);
}

function Row({ email, onOpen }: { readonly email: Headline; readonly onOpen: () => void }) {
	const { t } = useMessages(messages);
	const subject = email.subject || t("noSubject");
	return (
		<ValueRow
			data={{ "data-agentmailbox-email": email.id }}
			description={`${email.from || t("noSender")} · ${t("when", email.at)}`}
			label={email.unread ? <Strong>{subject}</Strong> : subject}
			onChoose={onOpen}
			value={email.unread ? t("unread") : undefined}
		/>
	);
}

function OneEmail({ held, id, onBack }: { readonly held: Held; readonly id: string; readonly onBack: () => void }) {
	const { t } = useMessages(messages);
	const { read } = held.can;
	const { overlap, pending, error } = useAction(held);
	const [email, setEmail] = useState<Email>();
	useEffect(() => {
		if (read === undefined) return;
		let isShown = true;
		void overlap((ctx) => read.open({ email: id }, ctx)).then((answer) => {
			if (isShown && answer.kind === "done") setEmail(answer.value);
		});
		return () => {
			isShown = false;
		};
	}, [read, id, overlap]);
	return (
		<Stack align="stretch" gap="medium">
			<Stack align="start">
				<Button hierarchy="tertiary" iconStart={<ArrowBackIcon />} onClick={onBack}>
					{t("back")}
				</Button>
			</Stack>
			<ErrorLine text={error} />
			{pending && email === undefined ? <Text className={styles.quiet}>{t("opening")}</Text> : null}
			{email === undefined ? null : <EmailShown email={email} />}
		</Stack>
	);
}

function EmailShown({ email }: { readonly email: Email }) {
	const { t } = useMessages(messages);
	return (
		<>
			<Heading className={styles.value} level={2}>
				{email.subject || t("noSubject")}
			</Heading>
			<MailFacts
				facts={[
					[t("from"), email.from || t("noSender")],
					[t("to"), email.to.join(", ")],
					[t("cc"), email.cc.join(", ")],
					[t("received"), t("when", email.at)],
					[t("files"), email.attachments.map(({ name }) => name).join(", ")],
				]}
			/>
			{email.proven ? null : <Problem words={t("unproven")} />}
			{email.text === "" ? <Text className={styles.quiet}>{t("noText")}</Text> : <MailText text={email.text} />}
			{email.cut ? <Text className={styles.quiet}>{t("cut")}</Text> : null}
		</>
	);
}

function Problem({ words }: { readonly words: string }) {
	return (
		<Notice.Root live={false} semantic="warning">
			<Notice.Icon />
			<Notice.Title>{words}</Notice.Title>
		</Notice.Root>
	);
}
