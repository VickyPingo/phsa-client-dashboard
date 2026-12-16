import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { ClientInsert, DECISIONS, MADE_CONTACT_OPTIONS } from '../lib/types';
import ClientForm from '../components/Clients/ClientForm';
import Spinner from '../components/ui/Spinner';
import Modal from '../components/ui/Modal';
import { MessageSquare, FormInput, Sparkles, CheckCircle2, AlertCircle, RefreshCw } from 'lucide-react';
import { formatDate } from '../lib/utils';

interface Props {
  onSuccess: () => void;
  onViewClient?: (id: string) => void;
}

interface DuplicateWarning {
  id: string;
  client_name: string;
  first_contact_date: string | null;
  pendingData: ClientInsert;
}

type Mode = 'facebook' | 'whatsapp' | 'manual';

function mapExtracted(data: Record<string, any>): Partial<ClientInsert> {
  const today = new Date().toISOString().split('T')[0];
  return {
    client_name:        data.clientName        || '',
    first_contact_date: data.firstContactDate  || today,
    first_contact_time: data.firstContactTime  || null,
    age:                data.age ? String(data.age) : null,
    sex:                data.sex               || null,
    reason_for_contact: data.reasonForContact  || null,
    how_found_us:       data.howFoundUs        || 'Unknown',
    phone_number:       data.phoneNumber       || null,
    country:            data.country           || null,
    locality:           data.locality          || null,
    province:           data.province          || null,
    referral_1:         data.referral1         || null,
    referral_2:         data.referral2         || null,
    made_contact_with_pc: MADE_CONTACT_OPTIONS.find(option => option === data.madeContactWithPC) ?? null,
    decision:           DECISIONS.find(option => option === data.decision) ?? null,
    notes:              data.notes             || null,
  };
}

export default function AddClientPage({ onSuccess, onViewClient }: Props) {
  const [mode, setMode] = useState<Mode>('facebook');
  const [fbChat, setFbChat] = useState('');
  const [waChat, setWaChat] = useState('');
  const [waSection, setWaSection] = useState('');
  const [waSectionOpen, setWaSectionOpen] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extracted, setExtracted] = useState<Partial<ClientInsert> | null>(null);
  const [saved, setSaved] = useState(false);
  const [savedMsg, setSavedMsg] = useState('Client saved successfully!');
  const [duplicate, setDuplicate] = useState<DuplicateWarning | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const handleExtract = async (source: 'facebook' | 'whatsapp') => {
    const text = source === 'facebook' ? fbChat : waChat;
    if (!text.trim()) return;
    setExtracting(true);
    setExtractError(null);
    setExtracted(null);
    try {
      const { data, error } = await supabase.functions.invoke('extract-client', {
        body: { chat: text, source },
      });
      if (error) throw new Error(error.message || 'Extraction failed. Please try again.');
      if (data?.error) throw new Error(data.error);
      setExtracted({ ...mapExtracted(data), contact_channel: source === 'whatsapp' ? 'WhatsApp' : 'Facebook' });
    } catch (err: any) {
      setExtractError(err.message || 'Something went wrong.');
    } finally {
      setExtracting(false);
    }
  };

  const doSave = async (data: ClientInsert) => {
    const { error } = await supabase.from('phsa_clients').insert(data);
    if (error) throw error;
    setSavedMsg('Client saved successfully!');
    setSaved(true);
    setTimeout(() => {
      setSaved(false);
      setExtracted(null);
      setFbChat('');
      setWaChat('');
      setWaSection('');
      setWaSectionOpen(false);
      onSuccess();
    }, 1500);
  };

  // Smart merge: only update fields that have a new non-null value,
  // preserving existing data for fields left blank in the new form.
  const doUpdate = async (id: string, newData: ClientInsert) => {
    setUpdating(true);
    setUpdateError(null);
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    (Object.entries(newData) as [keyof ClientInsert, unknown][]).forEach(([key, value]) => {
      if (value !== null && value !== '' && value !== undefined) {
        updates[key] = value;
      }
    });
    if (newData.country && !/^(south africa|sa|rsa)$/i.test(newData.country.trim())) {
      updates.province = null;
    }
    const { error } = await supabase
      .from('phsa_clients')
      .update(updates)
      .eq('id', id);
    setUpdating(false);
    if (error) {
      setUpdateError(error.message);
      return;
    }
    setDuplicate(null);
    setSavedMsg('Existing client updated successfully!');
    setSaved(true);
    setTimeout(() => {
      setSaved(false);
      setExtracted(null);
      setFbChat('');
      setWaChat('');
      setWaSection('');
      setWaSectionOpen(false);
      onSuccess();
    }, 1500);
  };

  const handleSave = async (data: ClientInsert) => {
    if (data.client_name && data.first_contact_date) {
      const { data: existing } = await supabase
        .from('phsa_clients')
        .select('id, client_name, first_contact_date')
        .eq('client_name', data.client_name)
        .eq('first_contact_date', data.first_contact_date)
        .limit(1);
      if (existing && existing.length > 0) {
        setDuplicate({ ...existing[0], pendingData: data });
        return;
      }
    }
    await doSave(data);
  };

  if (saved) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-4">
        <div className="w-16 h-16 bg-emerald-100 rounded-full flex items-center justify-center">
          <CheckCircle2 className="w-8 h-8 text-emerald-500" />
        </div>
        <p className="text-slate-700 font-semibold">{savedMsg}</p>
        <p className="text-slate-400 text-sm">Redirecting to clients list...</p>
      </div>
    );
  }

  const tabs: { id: Mode; icon: React.ReactNode; label: string }[] = [
    { id: 'facebook', icon: <MessageSquare className="w-4 h-4" />, label: 'Facebook Messenger' },
    { id: 'whatsapp', icon: <span className="text-sm leading-none">💬</span>, label: 'WhatsApp' },
    { id: 'manual',   icon: <FormInput className="w-4 h-4" />, label: 'Manual Entry' },
  ];

  const activeClass = 'bg-gradient-to-r from-primary-600 to-accent-600 text-white shadow-sm';
  const inactiveClass = 'text-slate-500 hover:text-slate-700';

  const appendWhatsAppSection = () => {
    if (!waSection.trim()) return;
    setWaChat(current => current.trimEnd() + (current.trim() ? '\n\n' : '') + waSection.trim());
    setWaSection('');
    setWaSectionOpen(false);
    setExtracted(null);
    setExtractError(null);
  };

  // Render in place so the chat input retains focus and its caret across edits.
  const renderChatExtractPanel = (source: 'facebook' | 'whatsapp') => {
    const text    = source === 'facebook' ? fbChat : waChat;
    const setText = source === 'facebook' ? setFbChat : setWaChat;
    const label   = source === 'facebook' ? 'Paste Facebook Messenger Chat' : 'Paste WhatsApp chat export here';
    const desc    = source === 'facebook'
      ? 'Paste a Facebook Messenger conversation and Claude will extract client details automatically.'
      : 'Paste a WhatsApp chat export and Claude will extract client details automatically.';
    const placeholder = source === 'facebook'
      ? '[Volunteer]: Hi, thank you for reaching out to PHSA...\n[Client]: I found out I\'m pregnant and I\'m really scared...'
      : '7 Apr 2026, 19:17 - Khanya Cekiso: Hi I need help\n7 Apr 2026, 19:18 - Vicky: Hello Khanya...';

    return (
      <div className="space-y-5">
        <div className="card p-5">
          <div className="flex items-start gap-3 mb-4">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-primary-500 to-accent-500 flex items-center justify-center flex-shrink-0">
              <Sparkles className="w-4 h-4 text-white" />
            </div>
            <div>
              <p className="font-semibold text-slate-700 text-sm">AI Chat Extraction</p>
              <p className="text-slate-400 text-xs mt-0.5">{desc}</p>
            </div>
          </div>
          <div>
            <label className="label">{label}</label>
            <textarea className="input font-mono text-xs" aria-label={label} rows={10} value={text} onChange={e => setText(e.target.value)} placeholder={placeholder} disabled={extracting} />
            {source === 'whatsapp' && (
              <div className="mt-3 space-y-3">
                <p className="text-xs text-slate-500">If WhatsApp stops copying at an image, voice note or document, copy the next text section and add it below. All sections will be combined before extraction. Attachments themselves are not read.</p>
                {!waSectionOpen ? (
                  <button type="button" className="btn-secondary" disabled={extracting || !waChat.trim()} onClick={() => setWaSectionOpen(true)}>+ Add another copied section</button>
                ) : (
                  <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                    <label className="label" htmlFor="whatsapp-next-section">Paste the next section after the attachment</label>
                    <textarea id="whatsapp-next-section" className="input font-mono text-xs" rows={4} value={waSection} onChange={e => setWaSection(e.target.value)} placeholder="Paste the next copied messages here..." disabled={extracting} />
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" className="btn-primary" disabled={extracting || !waSection.trim()} onClick={appendWhatsAppSection}>Add to conversation</button>
                      <button type="button" className="btn-secondary" onClick={() => { setWaSection(''); setWaSectionOpen(false); }}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          {extractError && (
            <div className="mt-3 flex items-center gap-2 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 text-sm text-rose-700">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              {extractError}
            </div>
          )}
          <div className="mt-4">
            <button onClick={() => handleExtract(source)} disabled={!text.trim() || extracting || (source === 'whatsapp' && waSectionOpen)} className="btn-primary">
              {extracting ? (
                <><Spinner size="sm" /> Extracting with Claude...</>
              ) : (
                <><Sparkles className="w-4 h-4" /> Extract Client Info</>
              )}
            </button>
          </div>
        </div>

        {extracted && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-emerald-600 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 text-sm">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              <span>Client information extracted! Review and complete the form below, then save.</span>
            </div>
            <div className="card p-5">
              <h3 className="font-semibold text-slate-700 text-sm mb-4">Review & Complete</h3>
              <ClientForm
                initial={extracted}
                onSubmit={handleSave}
                onCancel={() => { setExtracted(null); setText(''); if (source === 'whatsapp') { setWaSection(''); setWaSectionOpen(false); } }}
                submitLabel="Save Client"
              />
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-xl p-1 shadow-sm w-fit">
        {tabs.map(tab => (
          <button
            key={tab.id}
            onClick={() => { setMode(tab.id); setExtracted(null); setExtractError(null); }}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all ${mode === tab.id ? activeClass : inactiveClass}`}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      {mode === 'facebook' && renderChatExtractPanel('facebook')}
      {mode === 'whatsapp' && renderChatExtractPanel('whatsapp')}
      {mode === 'manual' && (
        <div className="card p-5">
          <h3 className="font-semibold text-slate-700 text-sm mb-4">New Client Details</h3>
          <ClientForm onSubmit={handleSave} onCancel={() => {}} submitLabel="Save Client" />
        </div>
      )}

      {/* ── Duplicate detection modal ──────────────────────────────────────── */}
      {duplicate && (
        <Modal open title="Client Already Exists" onClose={() => setDuplicate(null)} size="sm">
          <div className="space-y-4">
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
              <p className="text-sm text-amber-800">
                A record for <span className="font-semibold">{duplicate.client_name}</span> with
                first contact on <span className="font-semibold">{formatDate(duplicate.first_contact_date)}</span> already exists.
              </p>
              <p className="text-xs text-amber-600 mt-1">What would you like to do?</p>
            </div>

            {updateError && (
              <div className="bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 text-sm text-rose-700">
                {updateError}
              </div>
            )}

            <div className="flex flex-col gap-2">
              {/* Option 1 — Update existing (smart merge) */}
              <button
                className="btn-primary w-full justify-center gap-2"
                disabled={updating}
                onClick={() => doUpdate(duplicate.id, duplicate.pendingData)}
              >
                {updating ? (
                  <><Spinner size="sm" /> Updating...</>
                ) : (
                  <><RefreshCw className="w-4 h-4" /> Update Existing Record</>
                )}
              </button>
              <p className="text-xs text-slate-400 text-center -mt-1">
                Merges new information into the existing record, keeping any data already saved.
              </p>

              {/* Option 2 — View existing */}
              <button
                className="btn-secondary w-full justify-center"
                onClick={() => {
                  setDuplicate(null);
                  if (onViewClient) onViewClient(duplicate.id);
                }}
              >
                View Existing Record
              </button>

              {/* Option 3 — Save as new */}
              <button
                className="text-xs text-slate-400 hover:text-slate-600 py-1 underline underline-offset-2 text-center w-full"
                onClick={async () => {
                  const data = duplicate.pendingData;
                  setDuplicate(null);
                  await doSave(data);
                }}
              >
                Save as new client anyway
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
