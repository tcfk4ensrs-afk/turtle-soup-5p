import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyCR13RZjDzdqNgtlamt660z-_eYK5XIBIA",
  authDomain: "turtle-soup-5p.firebaseapp.com",
  databaseURL: "https://turtle-soup-5p-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "turtle-soup-5p",
  storageBucket: "turtle-soup-5p.firebasestorage.app",
  messagingSenderId: "674292040551",
  appId: "1:674292040551:web:9835ea34fb3e88e9afe5c2",
  measurementId: "G-PY0V9YW49R"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);
