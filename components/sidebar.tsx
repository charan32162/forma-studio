import { useState } from "react";
import {
  Search,
  Plus,
  MessageSquare,
  Ellipsis,
  Pencil,
  Trash2,
  X,
  HardDrive,
  KeyRound,
} from "lucide-react";
import type { Studio } from "./use-studio";
import { groupByDate, type Chat } from "../lib/studio";
import { Dialog, Mark } from "./dialog";

export function Sidebar({
  s,
  close,
  configured,
  guide,
}: {
  s: Studio;
  close: () => void;
  configured: boolean;
  guide: () => void;
}) {
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Chat>();
  const [deleting, setDeleting] = useState(false);
  const groups = groupByDate(s.workspace.chats, search);
  function finish() {
    setEditing(undefined);
    setDeleting(false);
  }
  return (
    <>
      <div className="side-head flex items-center gap-2.5">
        <Mark size={26} />
        <strong>Forma Studio</strong>
        <button
          className="icon ml-auto md:hidden"
          aria-label="Close sidebar"
          onClick={close}
        >
          <X size={18} />
        </button>
      </div>
      <button
        className="new primary"
        disabled={!s.ready || s.busy}
        onClick={() => {
          s.select(null);
          setSearch("");
          close();
          s.focus();
        }}
      >
        <Plus size={18} />
        New creation
      </button>
      <label className="search flex items-center gap-2">
        <Search size={17} />
        <input
          aria-label="Search conversations"
          type="search"
          placeholder="Search conversations"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      <nav aria-label="Conversations" className="flex-1 overflow-y-auto">
        {groups.length === 0 && (
          <div className="px-2">
            <h3>Recent</h3>
            <p className="side-empty">
              {search
                ? "No matching conversations."
                : "Your creations will appear here."}
            </p>
          </div>
        )}
        {groups.map(([label, chats]) => (
          <div key={label}>
            <h3 className="px-2">{label}</h3>
            {chats.map((chat) => (
              <div
                key={chat.id}
                className={
                  "history " + (chat.id === s.chat?.id ? "chosen" : "")
                }
              >
                <button
                  className="min-w-0 flex-1 flex items-center gap-2 text-left"
                  disabled={s.busy}
                  onClick={() => {
                    s.select(chat.id);
                    close();
                  }}
                >
                  <MessageSquare size={15} />
                  <span className="truncate">{chat.title}</span>
                </button>
                <button
                  disabled={s.busy}
                  className="icon"
                  aria-label={"Manage " + chat.title}
                  onClick={() => setEditing(chat)}
                >
                  <Ellipsis size={16} />
                </button>
              </div>
            ))}
          </div>
        ))}
      </nav>
      <footer className="side-footer">
        {!configured && (
          <button onClick={guide} className="setup">
            <KeyRound size={15} />
            Set up fal
          </button>
        )}
        <div className="flex items-center gap-2">
          <HardDrive size={15} />
          History on this device
        </div>
      </footer>
      {editing && (
        <Dialog
          title={deleting ? "Delete conversation?" : "Manage conversation"}
          onClose={finish}
        >
          {deleting ? (
            <>
              <p>
                This removes “{editing.title}” from this browser. Files on fal
                and running tasks are unaffected.
              </p>
              <div className="actions">
                <button className="secondary" onClick={finish}>
                  Cancel
                </button>
                <button
                  className="danger"
                  onClick={() => {
                    s.manage(editing.id);
                    finish();
                  }}
                >
                  Delete
                </button>
              </div>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const title = String(
                  new FormData(e.currentTarget).get("title"),
                ).trim();
                if (title) {
                  s.manage(editing.id, title);
                  finish();
                }
              }}
            >
              <label className="text-sm">
                Name
                <input
                  className="field"
                  defaultValue={editing.title}
                  required
                  maxLength={80}
                  pattern=".*\S.*"
                  name="title"
                />
              </label>
              <div className="actions">
                <button
                  type="button"
                  className="text-rose-300 mr-auto"
                  onClick={() => setDeleting(true)}
                >
                  <Trash2 size={15} />
                  Delete
                </button>
                <button className="primary">
                  <Pencil size={15} />
                  Rename
                </button>
              </div>
            </form>
          )}
        </Dialog>
      )}
    </>
  );
}
