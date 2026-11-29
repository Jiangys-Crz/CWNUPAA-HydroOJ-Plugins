// Run with Hydro's administrator CLI and the file produced by prepare_roster.py.
const fs = require('node:fs');
const { ContestModel, DomainModel, ObjectId, UserModel } = require('hydrooj');

const schools = require('./schools.json');
const stages = ['warmup', 'final'];

module.exports = async function importRoster(file, domain, warmupId, finalId) {
    if (String(warmupId) === String(finalId)) throw new Error('热身赛和正式赛必须是两场比赛');
    const contests = await Promise.all([warmupId, finalId].map((id) => ContestModel.get(domain, new ObjectId(id))));
    const people = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(people) || !people.length) throw new Error('名单为空');
    const assigned = new Map();
    const numbers = new Set();
    for (const person of people) {
        const identity = person.school + '/' + person.studentId;
        const number = person.school + '/' + person.localNumber;
        if (!Object.hasOwn(schools, person.school) || typeof person.studentId !== 'string' || !person.studentId
            || typeof person.leagueEligible !== 'boolean' || typeof person.schoolEligible !== 'boolean'
            || assigned.has(identity) || numbers.has(number)) throw new Error('名单中存在无效身份或校内重复记录');
        assigned.set(identity, person.localNumber);
        numbers.add(number);
    }
    const prior = await UserModel.getMulti({ 'trccpc.school': { $in: [...new Set(people.map((p) => p.school))] },
        studentId: { $in: people.map((p) => p.studentId) } }, ['studentId', 'trccpc']).toArray();
    for (const account of prior) {
        const number = assigned.get(account.trccpc.school + '/' + account.studentId);
        if (number && account.trccpc.localNumber !== number) throw new Error('同校学号在已有批次中对应不同的校内编号');
    }
    const tasks = [];
    for (const [i, stage] of stages.entries()) {
        const contest = contests[i];
        const phaseGroup = 'trccpc-' + stage + '-' + contest.docId;
        if (!contest.domjudgeUi?.league || contest.rule !== 'acm'
            || (contest.assign?.length && (contest.assign.length !== 1 || contest.assign[0] !== phaseGroup))) {
            throw new Error('目标比赛的联赛设置或阶段报名组与该批次不符');
        }
        for (const person of people) {
            const { username, password } = person[stage];
            if (username !== (i ? 'ft_' : 'wu_') + person.school.toLowerCase() + '_' + person.localNumber
                || !password || password === person[i ? 'warmup' : 'final'].password) throw new Error('账号文件与阶段不符');
            const existing = await UserModel.getByUname(domain, username);
            const mail = username + '@trccpc.invalid';
            if (existing) {
                const previous = existing._udoc.trccpc;
                if (existing.mail !== mail || (previous && (previous.school !== person.school
                    || existing._udoc.studentId !== person.studentId || previous.localNumber !== person.localNumber))) {
                    throw new Error('用户名已被其他身份使用：' + username);
                }
                await existing.checkPassword(password);
            }
            tasks.push({ person, username, password, mail, uid: existing?._id, contest, phaseGroup, stage });
        }
    }
    for (const [i, contest] of contests.entries()) {
        if (!contest.assign?.length) await ContestModel.edit(domain, contest.docId, { assign: ['trccpc-' + stages[i] + '-' + contest.docId] });
    }
    // Group membership is additive so later school batches preserve earlier schools.
    for (const task of tasks) {
        const { person, contest, phaseGroup, stage } = task;
        const uid = task.uid || await UserModel.create(task.mail, task.username, task.password);
        const { school, schoolGroup, enrollmentYear, leagueEligible, schoolEligible, localNumber } = person;
        await UserModel.setById(uid, { school: schools[school], studentId: person.studentId,
            trccpc: { school, enrollmentYear, leagueEligible, schoolEligible, localNumber, stage, ...(schoolGroup ? { schoolGroup } : {}) } });
        await UserModel.collGroup.updateOne({ domainId: domain, name: phaseGroup }, { $addToSet: { uids: uid } }, { upsert: true });
        await DomainModel.setUserInDomain(domain, uid, { join: true, displayName: person.name });
        let status = await ContestModel.getStatus(domain, contest.docId, uid);
        if (!status?.attend) {
            try {
                await ContestModel.attend(domain, contest.docId, uid, { unrank: !leagueEligible });
                continue;
            } catch (error) {
                status = await ContestModel.getStatus(domain, contest.docId, uid);
                if (!status?.attend) throw error;
            }
        }
        if (!!status.unrank !== !leagueEligible) await ContestModel.setStatus(domain, contest.docId, uid, { unrank: !leagueEligible });
    }
    return { people: people.length, accounts: tasks.length, leagueEligible: people.filter((p) => p.leagueEligible).length,
        schoolEligible: people.filter((p) => p.schoolEligible).length };
};
