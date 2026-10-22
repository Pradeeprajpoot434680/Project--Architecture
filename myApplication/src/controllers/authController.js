
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const users = require('../models/userModel');
const { jwtSecret } = require('../config/env');

const tokenFor = user =>
    jwt.sign(
        { sub: user.id, email: user.email },
        jwtSecret,
        { expiresIn: '2h' }
    );

exports.signup = async (req, res, next) => {
    try {
        const name = String(req.body.name || '').trim();
        const email = String(req.body.email || '').trim().toLowerCase();
        const password = String(req.body.password || '');

        if (
            name.length < 2 ||
            name.length > 120 ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
            password.length < 10 ||
            password.length > 72
        ) {
            return res.status(400).json({
                error: 'Provide a name, valid email, and password of 10–72 characters'
            });
        }

        if (await users.findByEmail(email)) {
            return res.status(409).json({
                error: 'Email already registered'
            });
        }

        const user = await users.create(
            name,
            email,
            await bcrypt.hash(password, 12)
        );

        res.status(201).json({
            user,
            token: tokenFor(user)
        });
    } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({
                error: 'Email already registered'
            });
        }

        next(e);
    }
};

exports.login = async (req, res, next) => {
    try {
        const email = String(req.body.email || '').trim().toLowerCase();
        const password = String(req.body.password || '');

        const user = await users.findByEmail(email);

        if (
            !user ||
            !(await bcrypt.compare(password, user.password_hash))
        ) {
            return res.status(401).json({
                error: 'Invalid email or password'
            });
        }

        const { password_hash, ...publicUser } = user;

        res.json({
            user: publicUser,
            token: tokenFor(user)
        });
    } catch (e) {
        next(e);
    }
};

exports.profile = async (req, res, next) => {
    try {
        const user = await users.findPublicById(req.user.sub);

        if (!user) {
            return res.status(404).json({
                error: 'User not found'
            });
        }

        res.json({ user });
    } catch (e) {
        next(e);
    }
};
