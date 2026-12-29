const express = require('express');
const multer = require('multer');


const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, './public/uploads')
    },
    filename: function (req, file, cb) {
        cb(null, Date.now() + '-' + file.originalname)
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 2 * 1024 * 1024 }, // 2MB
    fileFilter: (req, file, cb) => {
        if (
            file.mimetype == "image/png" ||
            file.mimetype == "image/jpg" ||
            file.mimetype == "image/jpeg" ||
            file.mimetype == "image/webp"
        ) {
            cb(null, true);
        } else {    
            cb(null, false);
            const err = new Error('Only .png, .jpg, .jpeg and .webp format allowed!')
            err.name = 'ExtensionError'
            return cb(err);
        }
    },
})

const file_upload = multer({ storage: storage });

module.exports = {upload, file_upload}