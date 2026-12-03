//! A count-only overlay also works for portable Windows builds without a registered toast identity.
use crate::{i18n, windows};
use std::time::Duration;
use tauri::{AppHandle, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::watch;

#[derive(Clone, Copy, Default)]
struct Notice {
    count: usize,
    review: bool,
}

pub struct Notices(watch::Sender<Notice>);

impl Notices {
    pub fn start(app: AppHandle) -> Self {
        let (tx, mut rx) = watch::channel(Notice::default());
        // One owner for the window and its timeout. Rapid copies replace the last
        // message and restart its timer, without queuing alerts or taking focus.
        tauri::async_runtime::spawn(async move {
            while rx.changed().await.is_ok() {
                let notice = *rx.borrow_and_update();
                let Ok(window) = open(&app, notice) else {
                    tracing::warn!("Could not display the clipboard notice");
                    continue;
                };
                while let Ok(Ok(())) =
                    tokio::time::timeout(Duration::from_secs(4), rx.changed()).await
                {
                    let next = *rx.borrow_and_update();
                    let _ = window.eval(script(next));
                }
                let _ = window.destroy();
            }
        });
        Self(tx)
    }

    pub fn show(&self, count: usize, review: bool) {
        self.0.send_replace(Notice { count, review });
    }
}

fn script(notice: Notice) -> String {
    // Only a count, the destination and the locale enter this static document.
    let de = i18n::is_german();
    format!(
        "window.clipboardNotice = [{}, {}, {}]; window.renderNotice?.();",
        notice.count, notice.review, de
    )
}

fn open(app: &AppHandle, notice: Notice) -> tauri::Result<WebviewWindow> {
    let window = WebviewWindowBuilder::new(
        app,
        "clipboard-notice",
        WebviewUrl::App("collector-notice.html".into()),
    )
    .initialization_script(script(notice))
    .title("GRABONAUT")
    .inner_size(330., 82.)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .focusable(false)
    .visible(false)
    .disable_drag_drop_handler()
    .build()?;
    windows::place_bottom_right(&window, false);
    let _ = window.set_ignore_cursor_events(true);
    if let Err(error) = window.show() {
        let _ = window.destroy();
        return Err(error);
    }
    Ok(window)
}
