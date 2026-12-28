// The question before an email goes out: the email as it will be sent, whole, and a yes or a no.

import { Button, Field, Stack, TextArea } from "@earendil-works/elanor-react";
import type { Static } from "@earendil-works/pi-roam/v1";
import { ErrorLine, type RequestFormProps, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { SendApproval } from "./contract.ts";
import { MailFacts, MailText } from "./mail-parts.tsx";
import { messages } from "./messages.ts";

/** What a card in a conversation shows of an email. */
const CARD = { letters: 800, lines: 14 };

type Props = RequestFormProps<Static<typeof SendApproval.input>, Static<typeof SendApproval.answer>>;

export function SendForm(form: Props) {
	const { t } = useMessages(messages);
	const { mail } = form.input;
	const beginning = mail.text.split("\n").slice(0, CARD.lines).join("\n").slice(0, CARD.letters);
	const isWhole = !form.compact || beginning === mail.text;
	return (
		<Stack align="stretch" gap="medium">
			<MailFacts
				facts={[
					[t("from"), mail.from],
					[t("to"), mail.to.join(", ")],
					[t("cc"), mail.cc.join(", ")],
					[t("subject"), mail.subject],
				]}
			/>
			<MailText text={isWhole ? mail.text : `${beginning.trimEnd()} …`} />
			{form.failed ? <ErrorLine text={t("answerFailed")} /> : null}
			{isWhole ? (
				<YesOrNo form={form} />
			) : (
				<Stack direction="row">
					<Button onClick={form.openSheet}>{t("readAll")}</Button>
				</Stack>
			)}
		</Stack>
	);
}

function YesOrNo({ form }: { readonly form: Props }) {
	const { t } = useMessages(messages);
	/** The words for the agent, once the person is about to say no. */
	const [why, setWhy] = useState<string>();
	if (!form.canAnswer) return null;
	if (why === undefined)
		return (
			<Stack direction="row" gap="small" wrap="wrap">
				<Button onClick={() => void form.answer(form.input)} pending={form.pending}>
					{t("send")}
				</Button>
				<Button disabled={form.pending} hierarchy="secondary" onClick={() => setWhy("")}>
					{t("dontSend")}
				</Button>
			</Stack>
		);
	const words = why.trim();
	return (
		<Stack align="stretch" gap="small">
			<Field.Root>
				<Field.Label>{t("why")}</Field.Label>
				<TextArea autoFocus maxLength={1000} onValueChange={setWhy} rows={2} value={why} />
			</Field.Root>
			<Stack direction="row" gap="small" wrap="wrap">
				<Button onClick={() => void form.decline(words === "" ? undefined : words)} pending={form.pending}>
					{t("dontSend")}
				</Button>
				<Button disabled={form.pending} hierarchy="tertiary" onClick={() => setWhy(undefined)}>
					{t("cancel")}
				</Button>
			</Stack>
		</Stack>
	);
}
