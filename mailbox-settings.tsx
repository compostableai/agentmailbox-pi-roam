// A mailbox's settings: whether each email waits for a yes, whose emails start an agent, and disconnecting it.

import { Button, Field, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import {
	ActionRow,
	ConfirmSheet,
	ErrorLine,
	InboxIcon,
	RowHeading,
	RowList,
	RowNote,
	RowSheet,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
	WarningIcon,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { isAddress, type MailboxKind, type Starts } from "./contract.ts";
import { KeysForm } from "./keys-form.tsx";
import { messages } from "./messages.ts";

export const SETTINGS_READ = ["address", "asks", "starts"] as const;
export const STATUS_READ = ["address", "trouble"] as const;

type Props = ThingSettingsProps<typeof MailboxKind, typeof SETTINGS_READ>;
type Manage = NonNullable<Props["held"]["can"]["manage"]>;

export function MailboxStatus({ held }: ThingSettingsProps<typeof MailboxKind, typeof STATUS_READ>) {
	const { t } = useMessages(messages);
	const { address, trouble } = held.data;
	return <Text>{trouble ?? address ?? t("notConnected")}</Text>;
}

export function MailboxSettings({ held, readOnly }: Props) {
	const { t } = useMessages(messages);
	const { address, asks, starts } = held.data;
	const manage = readOnly ? undefined : held.can.manage;
	const action = useAction(held);
	const [open, setOpen] = useState<"starts" | "stop-asking" | "keys" | "disconnect">();
	const close = () => setOpen(undefined);
	if (address === null) return <RowNote>{t("notConnected")}</RowNote>;
	return (
		<Stack align="stretch" gap="medium">
			<div>
				<RowHeading>{t("sending")}</RowHeading>
				<RowList>
					<SwitchRow
						checked={asks}
						description={t("asksHelp")}
						disabled={action.pending}
						label={t("asks")}
						{...(manage === undefined
							? {}
							: {
									onChange: (asks: boolean) => {
										if (asks) void action.run((ctx) => manage.setAsks({ asks }, ctx));
										else setOpen("stop-asking");
									},
								})}
					/>
				</RowList>
				{asks ? null : <RowNote Icon={WarningIcon}>{t("asksOff")}</RowNote>}
				<ErrorLine text={action.error} />
			</div>
			<div>
				<RowHeading>{t("incoming")}</RowHeading>
				<RowList>
					<ValueRow
						description={t("startsHelp")}
						label={t("starts")}
						value={starts === null ? t("startsOff") : t("startsOn", starts.from.length)}
						{...(manage === undefined ? {} : { onChoose: () => setOpen("starts") })}
					/>
				</RowList>
			</div>
			{manage === undefined ? null : (
				<div>
					<RowHeading>{t("connection")}</RowHeading>
					<RowList>
						<ActionRow label={t("newKeys")} onChoose={() => setOpen("keys")} />
						<ActionRow danger label={t("disconnect")} onChoose={() => setOpen("disconnect")} />
					</RowList>
				</div>
			)}
			{manage === undefined || open === undefined ? null : open === "starts" ? (
				<RowSheet Icon={InboxIcon} line={address} onClose={close} title={t("starts")}>
					{(sheet) => <StartsForm manage={manage} onDone={sheet.close} starts={starts} />}
				</RowSheet>
			) : open === "keys" ? (
				<RowSheet Icon={InboxIcon} line={address} onClose={close} title={t("newKeys")}>
					{(sheet) => <KeysForm connect={(keys, ctx) => manage.connect(keys, ctx)} onDone={sheet.close} />}
				</RowSheet>
			) : open === "stop-asking" ? (
				<ConfirmSheet
					act={t("stopAsking")}
					onClose={close}
					onConfirm={(ctx) => manage.setAsks({ asks: false }, ctx)}
					text={t("asksOff")}
					title={t("stopAskingTitle")}
				/>
			) : (
				<ConfirmSheet
					act={t("disconnect")}
					onClose={close}
					onConfirm={(ctx) => manage.disconnect(ctx)}
					text={t("disconnectHelp")}
					title={t("disconnectTitle")}
				/>
			)}
		</Stack>
	);
}

function StartsForm({
	starts,
	manage,
	onDone,
}: {
	readonly starts: Starts | null;
	readonly manage: Manage;
	readonly onDone: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	const [from, setFrom] = useState(starts?.from.join("\n") ?? "");
	const [task, setTask] = useState(starts?.task ?? "");
	const senders = linesOf(from);
	const wrong = senders.filter((each) => !isSender(each));
	const isReady = senders.length > 0 && wrong.length === 0 && task.trim() !== "";
	const save = async (next: Starts | null) => {
		const { kind } = await action.run((ctx) => manage.setStarts({ starts: next }, ctx));
		if (kind === "done") onDone();
	};
	return (
		<Stack align="stretch" gap="medium">
			<Field.Root invalid={wrong.length > 0}>
				<Field.Label>{t("senders")}</Field.Label>
				<TextArea onValueChange={setFrom} rows={3} value={from} />
				<Field.Description>
					{wrong.length === 0 ? t("sendersHelp") : t("sendersWrong", wrong.join(", "))}
				</Field.Description>
			</Field.Root>
			<Field.Root>
				<Field.Label>{t("task")}</Field.Label>
				<TextArea maxLength={4000} onValueChange={setTask} rows={5} value={task} />
				<Field.Description>{t("taskHelp")}</Field.Description>
			</Field.Root>
			<ErrorLine text={action.error} />
			<Stack direction="row" gap="small" wrap="wrap">
				<Button
					disabled={!isReady}
					onClick={() => void save({ from: senders, task: task.trim() })}
					pending={action.pending}
				>
					{t("save")}
				</Button>
				{starts === null ? null : (
					<Button disabled={action.pending} hierarchy="secondary" onClick={() => void save(null)}>
						{t("switchOff")}
					</Button>
				)}
			</Stack>
		</Stack>
	);
}

function linesOf(text: string): string[] {
	return text
		.split("\n")
		.map((line) => line.trim().toLowerCase())
		.filter((line) => line !== "");
}

/** An address, or a whole domain written `@example.com`. */
function isSender(line: string): boolean {
	return isAddress(line.startsWith("@") ? `anyone${line}` : line);
}
