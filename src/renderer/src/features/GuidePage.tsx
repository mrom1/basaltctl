import { useEffect, useState, type ReactNode } from 'react'
import { HANDOFF } from '@shared/branding'
import { useApp } from '../store'

interface Topic {
  id: string
  title: string
  body: ReactNode
}

/** How basaltctl and Basalt work, in one page: concepts, every setting, what to do when something fails. */
export function GuidePage({ onTour, onSetup }: { onTour: () => void; onSetup: () => void }): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const dir = settings?.basaltDir ?? '<Basalt folder>'
  const [settingsPath, setSettingsPath] = useState('%APPDATA%\\basaltctl\\basaltctl.json')
  useEffect(() => {
    void window.api.appInfo().then((i) => setSettingsPath(i.settingsPath))
  }, [])

  const topics: Topic[] = [
    {
      id: 'basics',
      title: 'Basalt and basaltctl',
      body: (
        <>
          <p><b>Basalt</b> is a local inference engine: it loads a large language model onto your NVIDIA Blackwell GPU (RTX 50-series), with what does not fit kept in system RAM, and serves it over the same API as OpenAI and Anthropic. It is a command-line program in its own folder.</p>
          <p><b>basaltctl</b> is the app around it: it writes Basalt's configuration from profiles, starts and stops it, shows what it does, keeps it updated and tells you what it costs. basaltctl is an unofficial companion, not part of the Basalt project.</p>
          <p>Getting going: <button className="link" onClick={onSetup}>run the setup</button>, then <button className="link" onClick={onTour}>take the tour</button>.</p>
        </>
      )
    },
    {
      id: 'profiles',
      title: 'Profiles and their settings',
      body: (
        <>
          <p>
            A profile is one model plus how to run it. Several profiles can use the same model, e.g. one for full speed and one that leaves room for other
            programs on the GPU. The Profiles page asks the plain questions (how long conversations get, how many requests at once, how much VRAM to leave
            free); the settings below are under Advanced there. Each start measures how much VRAM and RAM the profile takes on this PC.
          </p>
          <dl className="guide-dl">
            <dt>Context</dt><dd>The longest conversation, in tokens (a token is about ¾ of an English word). Memory for it grows only as conversations grow, so a large value costs little until used.</dd>
            <dt>KV cache</dt><dd>How that conversation memory is stored. int8 is the recommended balance; nvfp4 takes half the memory at a very small quality cost; fp16 is the most exact and the largest.</dd>
            <dt>Parallel requests</dt><dd>How many requests Basalt works on at once (slots). Useful for several agents at the same time; with 8, a single request runs 5-10% slower than with 1.</dd>
            <dt>VRAM reserve</dt><dd>Graphics memory Basalt leaves free for other programs, fixed at start. The model's parts that do not fit then run from RAM, a little slower.</dd>
            <dt>Conversation cache</dt><dd>RAM that keeps idle conversations, so an agent that comes back does not wait for its whole prompt to be read again.</dd>
            <dt>N-gram table</dt><dd>A large part of some models (Qwen4) that can stay on the SSD (default) or be locked in RAM, which is about 5% faster but takes its full size in RAM (20 GB for the Qwen4-35B-A3B Q8 pack).</dd>
            <dt>Images</dt><dd>Lets clients send pictures. "Dynamic" uses no VRAM between pictures.</dd>
            <dt>Unload when idle</dt><dd>Frees all VRAM after this many seconds without requests; the next request loads the model again.</dd>
            <dt>Network</dt><dd>Lets other devices on your network use Basalt, protected by the API key in Settings.</dd>
            <dt>Sampling</dt><dd>Temperature, top-p, top-k, min-p and repetition penalty for requests that do not send their own; a client's values always win. Left empty, the model's own values apply: each model file carries its maker's recommendation (Qwen4: temperature 1.0, top-p 0.95, top-k 20).</dd>
            <dt>Reasoning effort</dt><dd>How much the model thinks before answering, for requests that do not say. The levels come from the model's chat template, so they differ per model; Basalt reads them at start and the profile lists them while it runs. Off turns thinking off by default.</dd>
          </dl>
        </>
      )
    },
    {
      id: 'starting',
      title: 'Starting, and when it does not start',
      body: (
        <>
          <p>Start a profile on the Server page. Loading takes 15-60 seconds; the page then shows Basalt's own console with live speed, slots and hardware.</p>
          <p>When a start fails, the reason is shown in plain words, with the full console log under "Console log". Common ones:</p>
          <dl className="guide-dl">
            <dt>A DLL is missing</dt><dd>The CUDA libraries are not installed: Settings → Checks → Install CUDA libraries.</dd>
            <dt>Basalt refused the configuration</dt><dd>A setting the model does not take, often an extra engine flag. The message names it.</dd>
            <dt>Out of memory</dt><dd>Lower the context or parallel requests, or close other GPU programs.</dd>
            <dt>Port in use</dt><dd>Another program (or a Basalt started by hand) uses the port: stop it, or pick another port in the profile.</dd>
          </dl>
          <p>A Basalt that crashes after it was ready is restarted (up to 3 times in 10 minutes) with a notification; turn that off in Settings.</p>
        </>
      )
    },
    {
      id: 'models',
      title: 'Models',
      body: (
        <>
          <p>Basalt runs its own <b>.basalt</b> format: one file per model with everything inside. GGUF files (llama.cpp's format) do not run directly; Basalt's tools/convert converts them.</p>
          <p>Add model takes a Hugging Face link, downloads over several connections at once, can be paused and resumed, and checks the file against the checksum the repository published before using it.</p>
        </>
      )
    },
    {
      id: 'handoff',
      title: HANDOFF,
      body: (
        <>
          <p>
            For other programs that need the GPU while Basalt runs. In Settings, either choose them (start the program once and pick it from "Add a running
            program", browse for its .exe, or type its name), or let Basalt react to any program that holds a set amount of VRAM.
          </p>
          <p>
            Automatically, Basalt does as little as needed: nothing while there is room; when VRAM gets short, it starts again leaving more of it free (up to
            about 8 GB costs little speed); when RAM gets short, with lighter settings; when neither is enough, it pauses: the model unloads in seconds and
            the server keeps answering. It checks again while the program runs, and when the program closes it undoes what it did, unless you changed
            Basalt yourself meanwhile. Pause, stop and switching to a profile you choose are there too.
          </p>
        </>
      )
    },
    {
      id: 'energy',
      title: 'How energy is measured',
      body: (
        <p>Once a second while Basalt runs, basaltctl reads the GPU's own power meter; only that is counted, not the rest of the PC. Tokens come from Basalt's counters. Any other program on the GPU at the same time is counted too.</p>
      )
    },
    {
      id: 'updates',
      title: 'Updates',
      body: (
        <p>An update replaces Basalt's program files (bin, serve, tools, data, docs) and keeps the Python environment, your profiles, models and the CUDA and FFmpeg libraries basaltctl added. The version it replaces is kept, so "Go back" restores it in seconds. The server is stopped for the update and started again afterwards.</p>
      )
    },
    {
      id: 'files',
      title: 'Where things are',
      body: (
        <table className="table">
          <tbody>
            <tr><td>Settings, profiles, energy history</td><td className="mono">{settingsPath}</td></tr>
            <tr><td>Basalt</td><td className="mono">{dir}</td></tr>
            <tr><td>Configs written per profile, Basalt's token counts</td><td className="mono">{dir}\basaltctl</td></tr>
            <tr><td>Downloaded models (default)</td><td className="mono">{dir}\models\&lt;repository&gt;</td></tr>
            <tr><td>Python environment, portable Python</td><td className="mono">{dir}\.venv, {dir}\python</td></tr>
            <tr><td>CUDA and FFmpeg libraries</td><td className="mono">{dir}\bin</td></tr>
            <tr><td>Previous Basalt version (after an update)</td><td className="mono">{dir}\.basaltctl-previous</td></tr>
            <tr><td>The app's browser cache (can be deleted)</td><td className="mono">%APPDATA%\basaltctl</td></tr>
          </tbody>
        </table>
      )
    }
  ]

  return (
    <div className="guide">
      <nav className="guide-toc">
        <div className="label">Guide</div>
        {topics.map((t) => (
          <button key={t.id} className="link" onClick={() => document.getElementById(`guide-${t.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{t.title}</button>
        ))}
      </nav>
      <div className="guide-body">
        {topics.map((t) => (
          <section key={t.id} id={`guide-${t.id}`} className="section">
            <h2 className="label">{t.title}</h2>
            {t.body}
          </section>
        ))}
      </div>
    </div>
  )
}
