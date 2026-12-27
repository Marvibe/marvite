//! Writes a page to a PDF file: a web view that is never shown loads it and prints it to a file.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::mpsc::Sender;
use webkit2gtk::{LoadEvent, PrintOperation, PrintOperationExt, SettingsExt, WebContext, WebView, WebViewExt};

type Done = Result<(), String>;

/// Everything a running export needs to stay alive.
struct Job {
    _view: WebView,
    _print: Option<PrintOperation>,
    tmp: PathBuf,
    target: PathBuf,
    done: Sender<Done>,
}

type Shared = Rc<RefCell<Option<Job>>>;

fn finish(job: &Shared, result: Done) {
    let Some(job) = job.borrow_mut().take() else { return };
    let result = result.and_then(|_| std::fs::rename(&job.tmp, &job.target).map_err(|e| e.to_string()));
    if result.is_err() {
        let _ = std::fs::remove_file(&job.tmp);
    }
    let _ = job.done.send(result);
    // The web view must not go away inside its own signal.
    gtk::glib::idle_add_local_once(move || drop(job));
}

fn print(view: &WebView, job: &Shared) -> Done {
    let (tmp, setup, settings) = {
        let job = job.borrow();
        let Some(job) = job.as_ref() else { return Ok(()) };
        (job.tmp.clone(), gtk::PageSetup::new(), gtk::PrintSettings::new())
    };
    for set in [
        gtk::PageSetup::set_top_margin,
        gtk::PageSetup::set_bottom_margin,
        gtk::PageSetup::set_left_margin,
        gtk::PageSetup::set_right_margin,
    ] {
        set(&setup, 18.0, gtk::Unit::Mm);
    }
    // GTK's printer that writes files goes by its translated name.
    settings.set_printer(&gtk::glib::dgettext(Some("gtk30"), "Print to File"));
    let uri = gtk::glib::filename_to_uri(&tmp, None).map_err(|e| e.to_string())?;
    settings.set(gtk::PRINT_SETTINGS_OUTPUT_URI, Some(&uri));
    settings.set(gtk::PRINT_SETTINGS_OUTPUT_FILE_FORMAT, Some("pdf"));

    let operation = PrintOperation::new(view);
    operation.set_page_setup(&setup);
    operation.set_print_settings(&settings);
    let shared = job.clone();
    // "finished" follows "failed" too, but by then the job is gone.
    operation.connect_failed(move |_, e| finish(&shared, Err(format!("Could not create the PDF: {e}"))));
    let shared = job.clone();
    operation.connect_finished(move |_| finish(&shared, Ok(())));
    operation.print();
    if let Some(job) = job.borrow_mut().as_mut() {
        job._print = Some(operation);
    }
    Ok(())
}

/// Starts the export; `done` gets the outcome. Runs on the main thread. Files the page links to
/// load relative to `base`, and its scripts don't run.
pub fn export(html: &str, base: &Path, target: &Path, done: Sender<Done>) {
    let base = gtk::glib::filename_to_uri(base, None).ok();
    let name = target.file_name().unwrap_or_default().to_string_lossy();
    let tmp = target.with_file_name(format!(".{name}.marvite-tmp"));
    let view = WebView::with_context(&WebContext::new_ephemeral());
    if let Some(settings) = WebViewExt::settings(&view) {
        settings.set_enable_javascript(false);
        settings.set_print_backgrounds(true);
    }
    let job: Shared = Rc::new(RefCell::new(Some(Job {
        _view: view.clone(),
        _print: None,
        tmp,
        target: target.to_path_buf(),
        done,
    })));
    let shared = job.clone();
    view.connect_load_changed(move |view, event| {
        if event == LoadEvent::Finished {
            if let Err(e) = print(view, &shared) {
                finish(&shared, Err(e));
            }
        }
    });
    let shared = job.clone();
    view.connect_web_process_terminated(move |_, _| {
        finish(&shared, Err("Could not create the PDF: the page crashed".into()));
    });
    view.load_html(html, base.as_deref());
}
