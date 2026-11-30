use std::sync::Mutex;

pub struct AppState {
    pub room_id: Mutex<Option<String>>,
    pub hide_from_capture: Mutex<bool>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            room_id: Mutex::new(None),
            hide_from_capture: Mutex::new(false),
        }
    }
}
