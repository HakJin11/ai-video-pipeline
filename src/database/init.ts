import { db } from './database.js';
console.log('데이터베이스 초기화 완료');
console.log(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all());
